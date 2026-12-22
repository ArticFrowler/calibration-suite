//! The shared database: the same tables as this PC's SQLite file, on a PostgreSQL server, so
//! several PCs work on one set of data.
//!
//! Saves use the same optimistic version check as on one PC: a record is only written when it's
//! still the version this PC loaded, so two people can't overwrite each other (the second one is
//! told and gets the newer copy). Every save is also noted in a change list, which the other PCs
//! read every few seconds to pick up what changed.
//!
//! The database driver is async; it runs on its own thread, and the app's (sync) calls are sent to
//! it one at a time.

use crate::db::{is_unversioned, json_document, now_text, version_of, Change, Changes, CommitResult, DbError, DbInfo, DbResult, Dump, Lite, RemoteChange, Singleton, AUDIT, SCHEMA_VERSION};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sqlx::{Connection, PgConnection, Row};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::mpsc;

/// How to reach the shared server (kept in this PC's storage.json; the password in the keyring).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerConfig {
    pub host: String,
    pub port: Option<u16>,
    pub database: String,
    pub user: String,
    /// Require an encrypted (TLS) connection.
    #[serde(default)]
    pub ssl: bool,
}

impl ServerConfig {
    pub fn label(&self) -> String {
        format!("{}@{}:{}/{}", self.user, self.host, self.port.unwrap_or(5432), self.database)
    }
}

type Job = Box<dyn FnOnce(&tokio::runtime::Runtime, &mut Option<PgConnection>) + Send>;

pub struct PgStore {
    pub label: String,
    /// This PC's tag on its saves, so its own changes aren't sent back to it.
    origin: String,
    tx: std::sync::Mutex<mpsc::Sender<Job>>,
}

fn sql(e: sqlx::Error) -> DbError {
    DbError::Invalid(format!("Shared database: {e}"))
}

async fn connect(cfg: &ServerConfig, password: &str) -> Result<PgConnection, sqlx::Error> {
    use sqlx::postgres::{PgConnectOptions, PgSslMode};
    let opts = PgConnectOptions::new()
        .host(&cfg.host)
        .port(cfg.port.unwrap_or(5432))
        .database(&cfg.database)
        .username(&cfg.user)
        .password(password)
        .ssl_mode(if cfg.ssl { PgSslMode::Require } else { PgSslMode::Prefer })
        .application_name("Calibration Suite");
    tokio::time::timeout(std::time::Duration::from_secs(10), PgConnection::connect_with(&opts))
        .await
        .map_err(|_| sqlx::Error::Io(std::io::Error::new(std::io::ErrorKind::TimedOut, "no answer from the server in 10 s")))?
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS cs_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cs_entities (
    collection TEXT NOT NULL,
    id         TEXT NOT NULL,
    version    BIGINT,
    updated_at TEXT NOT NULL,
    data       TEXT NOT NULL,
    ord        BIGSERIAL,
    PRIMARY KEY (collection, id)
);
CREATE TABLE IF NOT EXISTS cs_audit (
    seq  BIGSERIAL PRIMARY KEY,
    id   TEXT NOT NULL UNIQUE,
    at   TEXT NOT NULL,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cs_singletons (key TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cs_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cs_files (
    id       TEXT PRIMARY KEY,
    name     TEXT NOT NULL,
    mime     TEXT,
    size     BIGINT NOT NULL,
    added_at TEXT NOT NULL,
    data     BYTEA NOT NULL
);
CREATE TABLE IF NOT EXISTS cs_changes (
    seq        BIGSERIAL PRIMARY KEY,
    collection TEXT NOT NULL,
    id         TEXT NOT NULL,
    op         TEXT NOT NULL,
    origin     TEXT NOT NULL,
    at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION cs_audit_locked() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'The audit trail can''t be changed or deleted from'; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS cs_audit_no_change ON cs_audit;
CREATE TRIGGER cs_audit_no_change BEFORE UPDATE OR DELETE ON cs_audit FOR EACH ROW EXECUTE FUNCTION cs_audit_locked();
"#;

impl PgStore {
    /// Connects (and makes the tables on a new database). `origin` tells this PC's saves apart.
    pub fn open(cfg: &ServerConfig, password: String, origin: String) -> DbResult<PgStore> {
        let (tx, rx) = mpsc::channel::<Job>();
        let (ready_tx, ready_rx) = mpsc::channel::<DbResult<()>>();
        let cfg2 = cfg.clone();
        std::thread::Builder::new()
            .name("shared-db".into())
            .spawn(move || {
                let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                    Ok(rt) => rt,
                    Err(e) => {
                        let _ = ready_tx.send(Err(DbError::Io(e)));
                        return;
                    }
                };
                let mut conn: Option<PgConnection> = None;
                let first = rt.block_on(async {
                    let mut c = connect(&cfg2, &password).await.map_err(sql)?;
                    migrate(&mut c).await?;
                    conn = Some(c);
                    Ok(())
                });
                let failed = first.is_err();
                let _ = ready_tx.send(first);
                if failed {
                    return;
                }
                // Keep the settings to reconnect after a dropped connection.
                let reconnect = move |rt: &tokio::runtime::Runtime, conn: &mut Option<PgConnection>| {
                    if conn.is_none() {
                        *conn = rt.block_on(connect(&cfg2, &password)).ok();
                    }
                };
                while let Ok(job) = rx.recv() {
                    reconnect(&rt, &mut conn);
                    job(&rt, &mut conn);
                }
            })
            .map_err(DbError::Io)?;
        ready_rx.recv().map_err(|_| DbError::Invalid("The shared database thread stopped.".into()))??;
        Ok(PgStore { label: cfg.label(), origin, tx: std::sync::Mutex::new(tx) })
    }

    /// Runs `f` on the database thread and waits for its answer.
    fn run<T: Send + 'static>(&self, f: impl for<'c> FnOnce(&'c mut PgConnection) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<T, DbError>> + Send + 'c>> + Send + 'static) -> DbResult<T> {
        let (rtx, rrx) = mpsc::channel();
        let job: Job = Box::new(move |rt, conn| {
            let out = match conn.as_mut() {
                None => Err(DbError::Invalid("Can't reach the shared database server. Check the network; it retries on the next save.".into())),
                Some(c) => rt.block_on(f(c)),
            };
            if let Err(DbError::Invalid(m)) = &out {
                if m.starts_with("Shared database:") && (m.contains("closed") || m.contains("error communicating") || m.contains("Broken pipe") || m.contains("Connection reset") || m.contains("timed out")) {
                    *conn = None; // reconnect before the next call
                }
            }
            let _ = rtx.send(out);
        });
        self.tx.lock().unwrap().send(job).map_err(|_| DbError::Invalid("The shared database thread stopped.".into()))?;
        rrx.recv().map_err(|_| DbError::Invalid("The shared database thread stopped.".into()))?
    }

    pub fn meta(&self, key: &str) -> DbResult<Option<String>> {
        let key = key.to_string();
        self.run(move |c| {
            Box::pin(async move { sqlx::query("SELECT value FROM cs_meta WHERE key = $1").bind(key).fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.try_get(0)).transpose().map_err(sql) })
        })
    }

    pub fn set_meta(&self, key: &str, value: &str) -> DbResult<()> {
        let (key, value) = (key.to_string(), value.to_string());
        self.run(move |c| {
            Box::pin(async move {
                sqlx::query("INSERT INTO cs_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(key).bind(value).execute(&mut *c).await.map_err(sql)?;
                Ok(())
            })
        })
    }

    pub fn is_empty(&self) -> DbResult<bool> {
        self.run(|c| {
            Box::pin(async move {
                let n: i64 = sqlx::query("SELECT (SELECT COUNT(*) FROM cs_entities) + (SELECT COUNT(*) FROM cs_singletons)").fetch_one(&mut *c).await.map_err(sql)?.try_get(0).map_err(sql)?;
                Ok(n == 0)
            })
        })
    }

    pub fn load_json(&self) -> DbResult<String> {
        self.run(|c| {
            Box::pin(async move {
                let rows = sqlx::query("SELECT collection, data FROM cs_entities ORDER BY collection, ord").fetch_all(&mut *c).await.map_err(sql)?;
                let entities: Vec<(String, String)> = rows.iter().map(|r| (r.get(0), r.get(1))).collect();
                let audit: Vec<String> = sqlx::query("SELECT data FROM cs_audit ORDER BY seq").fetch_all(&mut *c).await.map_err(sql)?.iter().map(|r| r.get(0)).collect();
                // Who's signed in is this PC's business, not the shared data's.
                let sing = sqlx::query("SELECT key, data FROM cs_singletons WHERE key <> 'currentUserId' ORDER BY key").fetch_all(&mut *c).await.map_err(sql)?;
                let singletons: Vec<(String, String)> = sing.iter().map(|r| (r.get(0), r.get(1))).collect();
                json_document(&entities, &audit, &singletons)
            })
        })
    }

    /// Same rules as on one PC, written so two PCs saving at the same moment can't both win.
    pub fn commit(&self, changes: &[Change], singletons: &[Singleton]) -> DbResult<CommitResult> {
        // Owned copies for the database thread.
        struct Ch {
            collection: String,
            id: String,
            op: String,
            base: Option<i64>,
            data: Option<String>,
        }
        for ch in changes {
            if ch.collection.is_empty() || ch.id.is_empty() {
                return Err(DbError::Invalid("A change is missing its collection or ID.".into()));
            }
        }
        let chs: Vec<Ch> = changes
            .iter()
            .map(|c| Ch { collection: c.collection.clone(), id: c.id.clone(), op: c.op.clone(), base: c.base_version, data: c.data.as_ref().map(|d| d.get().to_string()) })
            .collect();
        let sings: Vec<(String, String)> = singletons.iter().filter(|s| s.key != "currentUserId").map(|s| (s.key.clone(), s.data.get().to_string())).collect();
        let origin = self.origin.clone();
        self.run(move |c| {
            Box::pin(async move {
                let mut tx = c.begin().await.map_err(sql)?;
                let at = now_text();
                let (mut written, mut deleted) = (0usize, 0usize);
                let mut conflicts = Vec::new();
                let mut log: Vec<(String, String, &'static str)> = Vec::new();
                for ch in &chs {
                    if ch.collection == AUDIT {
                        if ch.op != "put" || ch.base.is_some() {
                            return Err(DbError::Invalid("The audit trail can only be added to.".into()));
                        }
                        let data = ch.data.clone().ok_or_else(|| DbError::Invalid("An audit entry has no data.".into()))?;
                        let n = sqlx::query("INSERT INTO cs_audit (id, at, data) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING")
                            .bind(&ch.id)
                            .bind(&at)
                            .bind(&data)
                            .execute(&mut *tx)
                            .await
                            .map_err(sql)?
                            .rows_affected();
                        if n > 0 {
                            written += 1;
                            log.push((AUDIT.into(), ch.id.clone(), "put"));
                        }
                        continue;
                    }
                    match ch.op.as_str() {
                        "put" => {
                            let data = ch.data.clone().ok_or_else(|| DbError::Invalid(format!("{} {} has no data.", ch.collection, ch.id)))?;
                            let version = version_of(&data);
                            let n = match ch.base {
                                // New: only if the ID is free (an unversioned list record just replaces).
                                None => {
                                    let ins = sqlx::query("INSERT INTO cs_entities (collection, id, version, updated_at, data) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (collection, id) DO NOTHING")
                                        .bind(&ch.collection)
                                        .bind(&ch.id)
                                        .bind(version)
                                        .bind(&at)
                                        .bind(&data)
                                        .execute(&mut *tx)
                                        .await
                                        .map_err(sql)?
                                        .rows_affected();
                                    if ins == 0 {
                                        // Taken. Replace it only if the stored one has no version either.
                                        sqlx::query("UPDATE cs_entities SET version = $3, updated_at = $4, data = $5 WHERE collection = $1 AND id = $2 AND (version IS NULL OR $6)")
                                            .bind(&ch.collection)
                                            .bind(&ch.id)
                                            .bind(version)
                                            .bind(&at)
                                            .bind(&data)
                                            .bind(is_unversioned(&ch.collection))
                                            .execute(&mut *tx)
                                            .await
                                            .map_err(sql)?
                                            .rows_affected()
                                    } else {
                                        ins
                                    }
                                }
                                // Edit: only if it's still the version this PC loaded.
                                Some(b) => sqlx::query("UPDATE cs_entities SET version = $3, updated_at = $4, data = $5 WHERE collection = $1 AND id = $2 AND version = $6")
                                    .bind(&ch.collection)
                                    .bind(&ch.id)
                                    .bind(version)
                                    .bind(&at)
                                    .bind(&data)
                                    .bind(b)
                                    .execute(&mut *tx)
                                    .await
                                    .map_err(sql)?
                                    .rows_affected(),
                            };
                            if n == 0 {
                                conflicts.push(format!("{} {}", ch.collection, ch.id));
                                continue;
                            }
                            written += 1;
                            log.push((ch.collection.clone(), ch.id.clone(), "put"));
                        }
                        "delete" => {
                            let n = sqlx::query("DELETE FROM cs_entities WHERE collection = $1 AND id = $2 AND ($3::BIGINT IS NULL OR version = $3)")
                                .bind(&ch.collection)
                                .bind(&ch.id)
                                .bind(ch.base)
                                .execute(&mut *tx)
                                .await
                                .map_err(sql)?
                                .rows_affected();
                            if n == 0 && ch.base.is_some() {
                                // Gone already is fine; changed since is a conflict.
                                let still: Option<i64> = sqlx::query("SELECT 1::BIGINT FROM cs_entities WHERE collection = $1 AND id = $2")
                                    .bind(&ch.collection)
                                    .bind(&ch.id)
                                    .fetch_optional(&mut *tx)
                                    .await
                                    .map_err(sql)?
                                    .map(|r| r.get(0));
                                if still.is_some() {
                                    conflicts.push(format!("{} {}", ch.collection, ch.id));
                                    continue;
                                }
                            }
                            deleted += n as usize;
                            log.push((ch.collection.clone(), ch.id.clone(), "delete"));
                        }
                        other => return Err(DbError::Invalid(format!("Unknown change \"{other}\"."))),
                    }
                }
                if !conflicts.is_empty() {
                    let _ = tx.rollback().await;
                    return Err(DbError::Conflict(conflicts));
                }
                for (k, data) in &sings {
                    sqlx::query("INSERT INTO cs_singletons (key, data) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET data = excluded.data")
                        .bind(k)
                        .bind(data)
                        .execute(&mut *tx)
                        .await
                        .map_err(sql)?;
                    written += 1;
                    log.push(("__singleton".into(), k.clone(), "put"));
                }
                for (col, id, op) in &log {
                    sqlx::query("INSERT INTO cs_changes (collection, id, op, origin) VALUES ($1, $2, $3, $4)").bind(col).bind(id).bind(*op).bind(&origin).execute(&mut *tx).await.map_err(sql)?;
                }
                tx.commit().await.map_err(sql)?;
                // Keep a day of changes: a PC away longer loads everything when it comes back.
                if rand_tick() {
                    let _ = sqlx::query("DELETE FROM cs_changes WHERE at < now() - interval '1 day'").execute(&mut *c).await;
                }
                Ok(CommitResult { written, deleted })
            })
        })
    }

    /// History clean-up: audit entries written before `before`. The row guard is off only inside
    /// this transaction; the other PCs reload afterwards.
    pub fn purge_audit(&self, before: &str) -> DbResult<usize> {
        let (before, origin) = (before.to_string(), self.origin.clone());
        self.run(move |c| {
            Box::pin(async move {
                let mut tx = c.begin().await.map_err(sql)?;
                sqlx::query("ALTER TABLE cs_audit DISABLE TRIGGER cs_audit_no_change").execute(&mut *tx).await.map_err(sql)?;
                let n = sqlx::query("DELETE FROM cs_audit WHERE at < $1").bind(&before).execute(&mut *tx).await.map_err(sql)?.rows_affected();
                sqlx::query("ALTER TABLE cs_audit ENABLE TRIGGER cs_audit_no_change").execute(&mut *tx).await.map_err(sql)?;
                sqlx::query("INSERT INTO cs_changes (collection, id, op, origin) VALUES ('', '', 'reload', $1)").bind(&origin).execute(&mut *tx).await.map_err(sql)?;
                tx.commit().await.map_err(sql)?;
                Ok(n as usize)
            })
        })
    }

    pub fn current_seq(&self) -> DbResult<i64> {
        self.run(|c| Box::pin(async move { sqlx::query("SELECT COALESCE(MAX(seq), 0) FROM cs_changes").fetch_one(&mut *c).await.map_err(sql)?.try_get(0).map_err(sql) }))
    }

    /// What other PCs changed after `since`, with each record as it's stored now.
    pub fn changes_since(&self, since: i64) -> DbResult<Changes> {
        let origin = self.origin.clone();
        self.run(move |c| {
            Box::pin(async move {
                let top: i64 = sqlx::query("SELECT COALESCE(MAX(seq), 0) FROM cs_changes").fetch_one(&mut *c).await.map_err(sql)?.try_get(0).map_err(sql)?;
                if top <= since {
                    return Ok(Changes { seq: top.max(since), changes: vec![], reload: false });
                }
                let oldest: Option<i64> = sqlx::query("SELECT MIN(seq) FROM cs_changes").fetch_one(&mut *c).await.map_err(sql)?.try_get(0).map_err(sql)?;
                let rows = sqlx::query("SELECT seq, collection, id, op FROM cs_changes WHERE seq > $1 AND seq <= $2 AND origin <> $3 ORDER BY seq").bind(since).bind(top).bind(&origin).fetch_all(&mut *c).await.map_err(sql)?;
                let pruned = oldest.is_some_and(|o| o > since + 1) && since > 0;
                if pruned || rows.len() > 5000 || rows.iter().any(|r| r.get::<String, _>(3) == "reload") {
                    return Ok(Changes { seq: top, changes: vec![], reload: true });
                }
                // The last change to each item is the one that counts.
                let mut last: Vec<(String, String)> = Vec::new();
                for r in &rows {
                    let key = (r.get::<String, _>(1), r.get::<String, _>(2));
                    last.retain(|k| *k != key);
                    last.push(key);
                }
                let mut out = Vec::new();
                for (col, id) in last {
                    let data: Option<String> = if col == AUDIT {
                        sqlx::query("SELECT data FROM cs_audit WHERE id = $1").bind(&id).fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.get(0))
                    } else if col == "__singleton" {
                        sqlx::query("SELECT data FROM cs_singletons WHERE key = $1").bind(&id).fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.get(0))
                    } else {
                        sqlx::query("SELECT data FROM cs_entities WHERE collection = $1 AND id = $2").bind(&col).bind(&id).fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.get(0))
                    };
                    let (op, data) = match data {
                        Some(d) => ("put", Some(RawValue::from_string(d).map_err(DbError::Json)?)),
                        None => ("delete", None),
                    };
                    out.push(RemoteChange { collection: col, id, op: op.into(), data });
                }
                Ok(Changes { seq: top, changes: out, reload: false })
            })
        })
    }

    pub fn set_secret(&self, key: &str, value: &str) -> DbResult<()> {
        let (k, v) = (key.to_string(), value.to_string());
        self.run(move |c| {
            Box::pin(async move {
                sqlx::query("INSERT INTO cs_secrets (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(k).bind(v).execute(&mut *c).await.map_err(sql)?;
                Ok(())
            })
        })
    }
    pub fn get_secret(&self, key: &str) -> DbResult<Option<String>> {
        let k = key.to_string();
        self.run(move |c| Box::pin(async move { Ok(sqlx::query("SELECT value FROM cs_secrets WHERE key = $1").bind(k).fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.get(0))) }))
    }
    pub fn secret_keys(&self, prefix: &str) -> DbResult<Vec<String>> {
        let p = prefix.to_string();
        self.run(move |c| {
            Box::pin(async move {
                let rows = sqlx::query("SELECT key FROM cs_secrets WHERE left(key, length($1)) = $1 ORDER BY key").bind(p).fetch_all(&mut *c).await.map_err(sql)?;
                Ok(rows.iter().map(|r| r.get(0)).collect())
            })
        })
    }
    pub fn delete_secret(&self, key: &str) -> DbResult<()> {
        let k = key.to_string();
        self.run(move |c| {
            Box::pin(async move {
                sqlx::query("DELETE FROM cs_secrets WHERE key = $1").bind(k).execute(&mut *c).await.map_err(sql)?;
                Ok(())
            })
        })
    }

    pub fn put_file(&self, id: &str, name: &str, mime: Option<&str>, bytes: &[u8]) -> DbResult<()> {
        let (id, name, mime, bytes) = (id.to_string(), name.to_string(), mime.map(String::from), bytes.to_vec());
        self.run(move |c| {
            Box::pin(async move {
                sqlx::query(
                    "INSERT INTO cs_files (id, name, mime, size, added_at, data) VALUES ($1, $2, $3, $4, $5, $6)
                     ON CONFLICT (id) DO UPDATE SET name = excluded.name, mime = excluded.mime, size = excluded.size, data = excluded.data",
                )
                .bind(id)
                .bind(name)
                .bind(mime)
                .bind(bytes.len() as i64)
                .bind(now_text())
                .bind(bytes)
                .execute(&mut *c)
                .await
                .map_err(sql)?;
                Ok(())
            })
        })
    }
    pub fn get_file(&self, id: &str) -> DbResult<Option<Vec<u8>>> {
        let id = id.to_string();
        self.run(move |c| Box::pin(async move { Ok(sqlx::query("SELECT data FROM cs_files WHERE id = $1").bind(id).fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.get(0))) }))
    }
    pub fn delete_file(&self, id: &str) -> DbResult<bool> {
        let id = id.to_string();
        self.run(move |c| Box::pin(async move { Ok(sqlx::query("DELETE FROM cs_files WHERE id = $1").bind(id).execute(&mut *c).await.map_err(sql)?.rows_affected() > 0) }))
    }

    fn dump(&self) -> DbResult<Dump> {
        self.run(|c| {
            Box::pin(async move {
                let mut d = Dump::default();
                for r in sqlx::query("SELECT key, value FROM cs_meta").fetch_all(&mut *c).await.map_err(sql)? {
                    d.meta.push((r.get(0), r.get(1)));
                }
                for r in sqlx::query("SELECT collection, id, version, updated_at, data FROM cs_entities ORDER BY collection, ord").fetch_all(&mut *c).await.map_err(sql)? {
                    d.entities.push((r.get(0), r.get(1), r.get(2), r.get(3), r.get(4)));
                }
                for r in sqlx::query("SELECT id, at, data FROM cs_audit ORDER BY seq").fetch_all(&mut *c).await.map_err(sql)? {
                    d.audit.push((r.get(0), r.get(1), r.get(2)));
                }
                for r in sqlx::query("SELECT key, data FROM cs_singletons WHERE key <> 'currentUserId'").fetch_all(&mut *c).await.map_err(sql)? {
                    d.singletons.push((r.get(0), r.get(1)));
                }
                for r in sqlx::query("SELECT key, value FROM cs_secrets").fetch_all(&mut *c).await.map_err(sql)? {
                    d.secrets.push((r.get(0), r.get(1)));
                }
                for r in sqlx::query("SELECT id, name, mime, size, added_at, data FROM cs_files").fetch_all(&mut *c).await.map_err(sql)? {
                    d.files.push((r.get(0), r.get(1), r.get(2), r.get(3), r.get(4), r.get(5)));
                }
                Ok(d)
            })
        })
    }

    /// A backup from the server is an ordinary SQLite backup file: it restores on any PC, shared or not.
    pub fn backup_to(&self, dest: &Path) -> DbResult<()> {
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let d = self.dump()?;
        let tmp = dest.with_extension("partial");
        let _ = std::fs::remove_file(&tmp);
        {
            let lite = Lite::open(&tmp)?;
            lite.load_dump(&Dump { meta: d.meta.iter().filter(|(k, _)| k != "schema_version").cloned().collect(), ..d })?;
            lite.checkpoint()?;
        }
        for ext in ["partial-wal", "partial-shm"] {
            let _ = std::fs::remove_file(dest.with_extension(ext));
        }
        std::fs::rename(&tmp, dest)?;
        Ok(())
    }

    /// Replaces everything on the server with a backup file's contents (or this PC's own data, when
    /// moving it to the server). Other PCs reload.
    pub fn restore_from(&self, src: &Path) -> DbResult<()> {
        let lite = Lite::open_backup(src)?;
        let d = lite.dump()?;
        drop(lite);
        let origin = self.origin.clone();
        self.run(move |c| {
            Box::pin(async move {
                let mut tx = c.begin().await.map_err(sql)?;
                // TRUNCATE doesn't fire the row trigger that guards the audit trail: a restore replaces it whole.
                sqlx::query("TRUNCATE cs_entities, cs_audit, cs_singletons, cs_secrets, cs_files").execute(&mut *tx).await.map_err(sql)?;
                for (k, v) in d.meta.iter().filter(|(k, _)| k != "schema_version") {
                    sqlx::query("INSERT INTO cs_meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(k).bind(v).execute(&mut *tx).await.map_err(sql)?;
                }
                for (col, id, ver, at, data) in &d.entities {
                    sqlx::query("INSERT INTO cs_entities (collection, id, version, updated_at, data) VALUES ($1, $2, $3, $4, $5)").bind(col).bind(id).bind(ver).bind(at).bind(data).execute(&mut *tx).await.map_err(sql)?;
                }
                for (id, at, data) in &d.audit {
                    sqlx::query("INSERT INTO cs_audit (id, at, data) VALUES ($1, $2, $3)").bind(id).bind(at).bind(data).execute(&mut *tx).await.map_err(sql)?;
                }
                for (k, data) in d.singletons.iter().filter(|(k, _)| k != "currentUserId") {
                    sqlx::query("INSERT INTO cs_singletons (key, data) VALUES ($1, $2)").bind(k).bind(data).execute(&mut *tx).await.map_err(sql)?;
                }
                for (k, v) in &d.secrets {
                    sqlx::query("INSERT INTO cs_secrets (key, value) VALUES ($1, $2)").bind(k).bind(v).execute(&mut *tx).await.map_err(sql)?;
                }
                for (id, name, mime, size, at, data) in &d.files {
                    sqlx::query("INSERT INTO cs_files (id, name, mime, size, added_at, data) VALUES ($1, $2, $3, $4, $5, $6)")
                        .bind(id)
                        .bind(name)
                        .bind(mime)
                        .bind(size)
                        .bind(at)
                        .bind(data)
                        .execute(&mut *tx)
                        .await
                        .map_err(sql)?;
                }
                // Tell the other PCs to load everything again.
                sqlx::query("INSERT INTO cs_changes (collection, id, op, origin) VALUES ('', '', 'reload', $1)").bind(&origin).execute(&mut *tx).await.map_err(sql)?;
                tx.commit().await.map_err(sql)?;
                Ok(())
            })
        })
    }

    pub fn info(&self) -> DbResult<DbInfo> {
        let label = self.label.clone();
        self.run(move |c| {
            Box::pin(async move {
                let mut counts = BTreeMap::new();
                for r in sqlx::query("SELECT collection, COUNT(*) FROM cs_entities GROUP BY collection").fetch_all(&mut *c).await.map_err(sql)? {
                    counts.insert(r.get::<String, _>(0), r.get::<i64, _>(1));
                }
                counts.insert(AUDIT.to_string(), sqlx::query("SELECT COUNT(*) FROM cs_audit").fetch_one(&mut *c).await.map_err(sql)?.get(0));
                let f = sqlx::query("SELECT COUNT(*), COALESCE(SUM(size), 0)::BIGINT FROM cs_files").fetch_one(&mut *c).await.map_err(sql)?;
                let size: i64 = sqlx::query("SELECT COALESCE(SUM(pg_total_relation_size(c.oid)), 0)::BIGINT FROM pg_class c WHERE c.relname LIKE 'cs\\_%' AND c.relkind = 'r'")
                    .fetch_one(&mut *c)
                    .await
                    .map_err(sql)?
                    .get(0);
                let meta = |k: &'static str| sqlx::query("SELECT value FROM cs_meta WHERE key = $1").bind(k);
                let created_at: Option<String> = meta("created_at").fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.get(0));
                let last_backup_at: Option<String> = meta("last_backup_at").fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.get(0));
                Ok(DbInfo { path: label, size_bytes: size.max(0) as u64, schema_version: SCHEMA_VERSION, created_at, last_backup_at, counts, files: f.get(0), file_bytes: f.get(1) })
            })
        })
    }
}

async fn migrate(c: &mut PgConnection) -> DbResult<()> {
    sqlx::raw_sql(SCHEMA).execute(&mut *c).await.map_err(sql)?;
    let have: Option<String> = sqlx::query("SELECT value FROM cs_meta WHERE key = 'schema_version'").fetch_optional(&mut *c).await.map_err(sql)?.map(|r| r.get(0));
    match have.and_then(|v| v.parse::<i64>().ok()) {
        None => {
            sqlx::query("INSERT INTO cs_meta (key, value) VALUES ('schema_version', $1) ON CONFLICT DO NOTHING").bind(SCHEMA_VERSION.to_string()).execute(&mut *c).await.map_err(sql)?;
            sqlx::query("INSERT INTO cs_meta (key, value) VALUES ('created_at', $1) ON CONFLICT DO NOTHING").bind(now_text()).execute(&mut *c).await.map_err(sql)?;
        }
        Some(v) if v > SCHEMA_VERSION => return Err(DbError::Invalid(format!("The shared database was set up by a newer version of the app (schema {v}); update the app on this PC."))),
        Some(_) => {}
    }
    Ok(())
}

/// Tries a server without keeping the connection: what it holds, for the setup screen.
pub fn probe(cfg: &ServerConfig, password: &str) -> Result<ProbeResult, String> {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|e| e.to_string())?;
    rt.block_on(async {
        let mut c = connect(cfg, password).await.map_err(|e| format!("Couldn't connect: {e}"))?;
        let version: String = sqlx::query("SELECT version()").fetch_one(&mut c).await.map_err(|e| e.to_string())?.get(0);
        let has: bool = sqlx::query("SELECT to_regclass('cs_entities') IS NOT NULL").fetch_one(&mut c).await.map_err(|e| e.to_string())?.get(0);
        let records: i64 = if has { sqlx::query("SELECT COUNT(*) FROM cs_entities").fetch_one(&mut c).await.map_err(|e| e.to_string())?.get(0) } else { 0 };
        // Can this login make the tables (a new database)?
        let can_create: bool = sqlx::query("SELECT has_database_privilege(current_database(), 'CREATE') OR has_schema_privilege('public', 'CREATE')").fetch_one(&mut c).await.map(|r| r.get(0)).unwrap_or(false);
        let _ = c.close().await;
        Ok(ProbeResult { server: version.split(" on ").next().unwrap_or(&version).to_string(), has_data: records > 0, records, can_create })
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub server: String,
    pub has_data: bool,
    pub records: i64,
    pub can_create: bool,
}

fn rand_tick() -> bool {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    N.fetch_add(1, Ordering::Relaxed) % 200 == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(s: &str) -> Option<Box<RawValue>> {
        Some(RawValue::from_string(s.to_string()).unwrap())
    }
    fn put(col: &str, id: &str, base: Option<i64>, json: &str) -> Change {
        Change { collection: col.into(), id: id.into(), op: "put".into(), base_version: base, data: raw(json) }
    }

    /// Needs a PostgreSQL server: CS_TEST_PG=1 with postgres/pgpass on 127.0.0.1, database cs_shared_test.
    #[test]
    fn shared_server_round_trip() {
        if std::env::var("CS_TEST_PG").is_err() {
            return;
        }
        let cfg = ServerConfig { host: "127.0.0.1".into(), port: Some(5432), database: "cs_shared_test".into(), user: "postgres".into(), ssl: false };
        let a = PgStore::open(&cfg, "pgpass".into(), "pc-a".into()).unwrap();
        a.run(|c| Box::pin(async move { sqlx::query("TRUNCATE cs_entities, cs_audit, cs_singletons, cs_secrets, cs_files, cs_changes").execute(&mut *c).await.map_err(sql)?; Ok(()) })).unwrap();
        assert!(a.is_empty().unwrap());
        let s0 = a.current_seq().unwrap();
        a.commit(&[put("assets", "CAL-1", None, r#"{"id":"CAL-1","version":1}"#), put(AUDIT, "AUD-x1", None, r#"{"id":"AUD-x1"}"#)], &[Singleton { key: "currentUserId".into(), data: RawValue::from_string("\"USR-1\"".into()).unwrap() }]).unwrap();
        // Edits need the loaded version; a stale one is refused and nothing in the batch is kept.
        a.commit(&[put("assets", "CAL-1", Some(1), r#"{"id":"CAL-1","version":2,"n":"x"}"#)], &[]).unwrap();
        assert!(matches!(a.commit(&[put("assets", "CAL-2", None, r#"{"id":"CAL-2","version":1}"#), put("assets", "CAL-1", Some(1), r#"{"id":"CAL-1","version":2}"#)], &[]), Err(DbError::Conflict(_))));
        assert!(matches!(a.commit(&[put("assets", "CAL-1", None, r#"{"id":"CAL-1","version":1}"#)], &[]), Err(DbError::Conflict(_))));
        let all: serde_json::Value = serde_json::from_str(&a.load_json().unwrap()).unwrap();
        assert_eq!(all["collections"]["assets"].as_array().unwrap().len(), 1);
        assert_eq!(all["collections"]["auditLog"].as_array().unwrap().len(), 1);
        assert!(all["singletons"].get("currentUserId").is_none(), "who's signed in isn't shared");
        // The audit trail can't be edited on the server either.
        assert!(a.run(|c| Box::pin(async move { sqlx::query("DELETE FROM cs_audit").execute(&mut *c).await.map_err(sql)?; Ok(()) })).is_err());
        // The other PC sees A's changes; A doesn't get its own back.
        let b = PgStore::open(&cfg, "pgpass".into(), "pc-b".into()).unwrap();
        let ch = b.changes_since(s0).unwrap();
        assert!(!ch.reload);
        let mut names: Vec<String> = ch.changes.iter().map(|c| format!("{} {} {}", c.collection, c.id, c.op)).collect();
        names.sort();
        assert_eq!(names, vec!["assets CAL-1 put", "auditLog AUD-x1 put"]);
        assert!(ch.changes.iter().find(|c| c.id == "CAL-1").unwrap().data.as_ref().unwrap().get().contains("\"version\":2"));
        assert!(a.changes_since(s0).unwrap().changes.is_empty());
        // Files, secrets, backup to a SQLite file and restore from it.
        a.put_file("ATT-1", "c.pdf", Some("application/pdf"), b"%PDF").unwrap();
        a.set_secret("pw:USR-1", "hash").unwrap();
        let bk = std::env::temp_dir().join(format!("cs-pg-bk-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&bk);
        a.backup_to(&bk).unwrap();
        a.commit(&[put("assets", "CAL-9", None, r#"{"id":"CAL-9","version":1}"#)], &[]).unwrap();
        let before = a.current_seq().unwrap();
        a.restore_from(&bk).unwrap();
        let all: serde_json::Value = serde_json::from_str(&a.load_json().unwrap()).unwrap();
        assert_eq!(all["collections"]["assets"].as_array().unwrap().len(), 1);
        assert_eq!(a.get_file("ATT-1").unwrap().unwrap(), b"%PDF");
        assert_eq!(a.secret_keys("pw:").unwrap(), vec!["pw:USR-1".to_string()]);
        assert!(b.changes_since(before).unwrap().reload, "a restore makes the other PCs reload");
        // The backup is a normal local database.
        let lite = crate::db::Db::open(&bk).unwrap();
        assert!(lite.load_json().unwrap().contains("CAL-1"));
        assert!(a.info().unwrap().counts["assets"] == 1);
        let p = probe(&cfg, "pgpass").unwrap();
        assert!(p.has_data && p.records == 1);
        assert!(probe(&cfg, "wrong").is_err());
    }
}
