//! The app's database: one SQLite file in the app's data folder.
//!
//! The screens keep their own copy of the data and send every change here as a small batch, which
//! is written in one transaction. Records are stored as JSON documents by collection and ID, so the
//! data model can grow without table migrations; what SQLite adds is durability, atomic saves,
//! version checks (two windows or PCs can't overwrite each other), an append-only audit trail and
//! online backups.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const SCHEMA_VERSION: i64 = 1;
/// The audit trail: rows can be added, never changed or removed (ISO/IEC 17025 record keeping).
pub const AUDIT: &str = "auditLog";

#[derive(Debug)]
pub enum DbError {
    Sql(rusqlite::Error),
    Io(std::io::Error),
    Json(serde_json::Error),
    /// Someone else saved the same record since it was loaded.
    Conflict(Vec<String>),
    Invalid(String),
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DbError::Sql(e) => write!(f, "Database error: {e}"),
            DbError::Io(e) => write!(f, "File error: {e}"),
            DbError::Json(e) => write!(f, "Data error: {e}"),
            DbError::Conflict(ids) => write!(f, "Changed by someone else since it was loaded: {}", ids.join(", ")),
            DbError::Invalid(m) => write!(f, "{m}"),
        }
    }
}

impl From<rusqlite::Error> for DbError {
    fn from(e: rusqlite::Error) -> Self {
        DbError::Sql(e)
    }
}
impl From<std::io::Error> for DbError {
    fn from(e: std::io::Error) -> Self {
        DbError::Io(e)
    }
}
impl From<serde_json::Error> for DbError {
    fn from(e: serde_json::Error) -> Self {
        DbError::Json(e)
    }
}

// Commands return errors as plain text for the screens to show.
impl Serialize for DbError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type DbResult<T> = Result<T, DbError>;

/// One change in a save batch.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub collection: String,
    pub id: String,
    /// "put" (add or replace) or "delete".
    pub op: String,
    /// The version the screen loaded; None for a new record. A put or delete is refused when the
    /// stored version is different (someone else saved in between).
    pub base_version: Option<i64>,
    /// The record (for put).
    pub data: Option<Box<RawValue>>,
}

/// One-of-a-kind values (settings, current user) stored by key.
#[derive(Debug, Deserialize)]
pub struct Singleton {
    pub key: String,
    pub data: Box<RawValue>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub written: usize,
    pub deleted: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbInfo {
    pub path: String,
    pub size_bytes: u64,
    pub schema_version: i64,
    pub created_at: Option<String>,
    pub last_backup_at: Option<String>,
    pub counts: BTreeMap<String, i64>,
    pub files: i64,
    pub file_bytes: i64,
}

/// The local SQLite database (one file on this PC).
pub struct Lite {
    pub path: PathBuf,
    conn: Mutex<Connection>,
}

pub fn now_text() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

impl Lite {
    pub fn open(path: &Path) -> DbResult<Lite> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )?;
        let db = Lite { path: path.to_path_buf(), conn: Mutex::new(conn) };
        db.migrate()?;
        Ok(db)
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        // A panic while holding the lock can't leave SQLite half-written (transactions), so carry on.
        self.conn.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn migrate(&self) -> DbResult<()> {
        let c = self.conn();
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS meta (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS entities (
                collection TEXT NOT NULL,
                id         TEXT NOT NULL,
                version    INTEGER,
                updated_at TEXT NOT NULL,
                data       TEXT NOT NULL,
                PRIMARY KEY (collection, id)
             );
             CREATE TABLE IF NOT EXISTS audit (
                seq  INTEGER PRIMARY KEY AUTOINCREMENT,
                id   TEXT NOT NULL UNIQUE,
                at   TEXT NOT NULL,
                data TEXT NOT NULL
             );
             CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit
                BEGIN SELECT RAISE(ABORT, 'The audit trail can''t be changed'); END;
             CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit
                BEGIN SELECT RAISE(ABORT, 'The audit trail can''t be deleted from'); END;
             CREATE TABLE IF NOT EXISTS singletons (
                key  TEXT PRIMARY KEY,
                data TEXT NOT NULL
             );
             -- Passwords for other databases, only where the system has no keyring.
             CREATE TABLE IF NOT EXISTS secrets (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS files (
                id         TEXT PRIMARY KEY,
                name       TEXT NOT NULL,
                mime       TEXT,
                size       INTEGER NOT NULL,
                added_at   TEXT NOT NULL,
                data       BLOB NOT NULL
             );",
        )?;
        let have: Option<i64> = c
            .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get::<_, String>(0))
            .optional()?
            .and_then(|v| v.parse().ok());
        match have {
            None => {
                c.execute("INSERT INTO meta (key, value) VALUES ('schema_version', ?1)", params![SCHEMA_VERSION.to_string()])?;
                c.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('created_at', ?1)", params![now_text()])?;
            }
            Some(v) if v > SCHEMA_VERSION => {
                return Err(DbError::Invalid(format!(
                    "This database was made by a newer version of the app (schema {v}); update the app to open it."
                )));
            }
            Some(_) => {} // Future migrations go here, one version at a time.
        }
        Ok(())
    }

    #[allow(dead_code)]
    pub fn meta(&self, key: &str) -> DbResult<Option<String>> {
        Ok(self.conn().query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| r.get(0)).optional()?)
    }

    pub fn set_meta(&self, key: &str, value: &str) -> DbResult<()> {
        self.conn().execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    /// True when nothing has been saved yet (a new install).
    pub fn is_empty(&self) -> DbResult<bool> {
        let c = self.conn();
        let n: i64 = c.query_row("SELECT (SELECT COUNT(*) FROM entities) + (SELECT COUNT(*) FROM singletons)", [], |r| r.get(0))?;
        Ok(n == 0)
    }

    /// Everything, as one JSON document (see `json_document`).
    pub fn load_json(&self) -> DbResult<String> {
        let c = self.conn();
        // In the order records were first saved (an edit keeps its row), so lists come back as they were.
        let mut q = c.prepare("SELECT collection, data FROM entities ORDER BY collection, rowid")?;
        let entities: Vec<(String, String)> = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        let mut q = c.prepare("SELECT data FROM audit ORDER BY seq")?;
        let audit: Vec<String> = q.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        let mut q = c.prepare("SELECT key, data FROM singletons ORDER BY key")?;
        let singletons: Vec<(String, String)> = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        json_document(&entities, &audit, &singletons)
    }

    /// Saves a batch in one transaction: all of it or none of it.
    pub fn commit(&self, changes: &[Change], singletons: &[Singleton]) -> DbResult<CommitResult> {
        let mut c = self.conn();
        let tx = c.transaction()?;
        let at = now_text();
        let mut written = 0;
        let mut deleted = 0;
        let mut conflicts = Vec::new();
        for ch in changes {
            if ch.collection.is_empty() || ch.id.is_empty() {
                return Err(DbError::Invalid("A change is missing its collection or ID.".into()));
            }
            if ch.collection == AUDIT {
                // Append only.
                if ch.op != "put" || ch.base_version.is_some() {
                    return Err(DbError::Invalid("The audit trail can only be added to.".into()));
                }
                let data = ch.data.as_ref().ok_or_else(|| DbError::Invalid("An audit entry has no data.".into()))?;
                let exists: bool = tx.query_row("SELECT 1 FROM audit WHERE id = ?1", params![ch.id], |_| Ok(true)).optional()?.unwrap_or(false);
                if exists {
                    continue; // Already written (a retried save).
                }
                tx.execute("INSERT INTO audit (id, at, data) VALUES (?1, ?2, ?3)", params![ch.id, at, data.get()])?;
                written += 1;
                continue;
            }
            let stored: Option<Option<i64>> = tx
                .query_row("SELECT version FROM entities WHERE collection = ?1 AND id = ?2", params![ch.collection, ch.id], |r| r.get::<_, Option<i64>>(0))
                .optional()?;
            let clash = match (&stored, ch.base_version) {
                // New record, but a versioned one with that ID is already stored. (Records with no
                // version, like the equipment-type list, are simply replaced.)
                (Some(Some(_)), None) if ch.op == "put" => !is_unversioned(&ch.collection),
                // Edit or delete of a record that changed since it was loaded.
                (Some(v), Some(b)) => *v != Some(b),
                // Edit of a record someone else deleted.
                (None, Some(_)) => ch.op == "put",
                _ => false,
            };
            if clash {
                conflicts.push(format!("{} {}", ch.collection, ch.id));
                continue;
            }
            match ch.op.as_str() {
                "put" => {
                    let data = ch.data.as_ref().ok_or_else(|| DbError::Invalid(format!("{} {} has no data.", ch.collection, ch.id)))?;
                    let version = version_of(data.get());
                    tx.execute(
                        "INSERT INTO entities (collection, id, version, updated_at, data) VALUES (?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT(collection, id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at, data = excluded.data",
                        params![ch.collection, ch.id, version, at, data.get()],
                    )?;
                    written += 1;
                }
                "delete" => {
                    deleted += tx.execute("DELETE FROM entities WHERE collection = ?1 AND id = ?2", params![ch.collection, ch.id])?;
                }
                other => return Err(DbError::Invalid(format!("Unknown change \"{other}\"."))),
            }
        }
        if !conflicts.is_empty() {
            // Dropping the transaction rolls it back.
            return Err(DbError::Conflict(conflicts));
        }
        for s in singletons {
            tx.execute(
                "INSERT INTO singletons (key, data) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
                params![s.key, s.data.get()],
            )?;
            written += 1;
        }
        tx.commit()?;
        Ok(CommitResult { written, deleted })
    }

    // ----- secrets (never sent to the screens) -----

    pub fn set_secret(&self, key: &str, value: &str) -> DbResult<()> {
        self.conn().execute("INSERT INTO secrets (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, value])?;
        Ok(())
    }
    pub fn get_secret(&self, key: &str) -> DbResult<Option<String>> {
        Ok(self.conn().query_row("SELECT value FROM secrets WHERE key = ?1", params![key], |r| r.get(0)).optional()?)
    }
    /// Every secret key starting with this prefix.
    pub fn secret_keys(&self, prefix: &str) -> DbResult<Vec<String>> {
        let conn = self.conn();
        let mut st = conn.prepare("SELECT key FROM secrets WHERE substr(key, 1, ?2) = ?1 ORDER BY key")?;
        let rows = st.query_map(params![prefix, prefix.len() as i64], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
    pub fn delete_secret(&self, key: &str) -> DbResult<()> {
        self.conn().execute("DELETE FROM secrets WHERE key = ?1", params![key])?;
        Ok(())
    }

    // ----- files (attachments), stored in the database so a backup holds them too -----

    pub fn put_file(&self, id: &str, name: &str, mime: Option<&str>, bytes: &[u8]) -> DbResult<()> {
        self.conn().execute(
            "INSERT INTO files (id, name, mime, size, added_at, data) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, mime = excluded.mime, size = excluded.size, data = excluded.data",
            params![id, name, mime, bytes.len() as i64, now_text(), bytes],
        )?;
        Ok(())
    }

    pub fn get_file(&self, id: &str) -> DbResult<Option<Vec<u8>>> {
        Ok(self.conn().query_row("SELECT data FROM files WHERE id = ?1", params![id], |r| r.get(0)).optional()?)
    }

    pub fn delete_file(&self, id: &str) -> DbResult<bool> {
        Ok(self.conn().execute("DELETE FROM files WHERE id = ?1", params![id])? > 0)
    }

    // ----- backups -----

    /// Copies the whole database (records, audit trail, files) to `dest` while the app keeps running.
    pub fn backup_to(&self, dest: &Path) -> DbResult<()> {
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let c = self.conn();
        // Write to a temporary name first so a half-written backup never looks like a real one.
        let tmp = dest.with_extension("partial");
        let _ = std::fs::remove_file(&tmp);
        {
            let mut target = Connection::open(&tmp)?;
            let b = rusqlite::backup::Backup::new(&c, &mut target)?;
            b.run_to_completion(256, std::time::Duration::from_millis(0), None)?;
        }
        std::fs::rename(&tmp, dest)?;
        Ok(())
    }

    /// Checks a file is one of our backups (and not from a newer app, and not damaged).
    fn check_backup(src: &Path) -> DbResult<()> {
        let check = Connection::open_with_flags(src, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let v: Option<String> = check
            .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get(0))
            .optional()
            .map_err(|_| DbError::Invalid("That file isn't a Calibration Suite backup.".into()))?;
        let v: i64 = v.and_then(|x| x.parse().ok()).ok_or_else(|| DbError::Invalid("That file isn't a Calibration Suite backup.".into()))?;
        if v > SCHEMA_VERSION {
            return Err(DbError::Invalid("That backup was made by a newer version of the app.".into()));
        }
        let ok: String = check.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if ok != "ok" {
            return Err(DbError::Invalid(format!("That backup is damaged ({ok}).")));
        }
        Ok(())
    }

    /// A backup (or this PC's database), opened read-only to copy from.
    pub fn open_backup(src: &Path) -> DbResult<Lite> {
        Self::check_backup(src)?;
        let conn = Connection::open_with_flags(src, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Ok(Lite { path: src.to_path_buf(), conn: Mutex::new(conn) })
    }

    /// Removes audit entries written before `before` (history clean-up, Settings › Data). The guard
    /// that stops any other change to the audit trail is lifted only for this, inside one transaction.
    pub fn purge_audit(&self, before: &str) -> DbResult<usize> {
        let mut c = self.conn();
        let tx = c.transaction()?;
        tx.execute_batch("DROP TRIGGER IF EXISTS audit_no_delete;")?;
        let n = tx.execute("DELETE FROM audit WHERE at < ?1", params![before])?;
        tx.execute_batch("CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'The audit trail can''t be deleted from'); END;")?;
        tx.commit()?;
        Ok(n)
    }

    /// Folds the write-ahead log into the file, so the database is one file (for a backup made from a server).
    pub fn checkpoint(&self) -> DbResult<()> {
        self.conn().query_row("PRAGMA journal_mode = DELETE", [], |_| Ok(()))?;
        Ok(())
    }

    /// Replaces the database's contents with a backup's. The screens reload afterwards.
    pub fn restore_from(&self, src: &Path) -> DbResult<()> {
        Self::check_backup(src)?;
        let mut c = self.conn();
        let source = Connection::open_with_flags(src, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let b = rusqlite::backup::Backup::new(&source, &mut c)?;
        b.run_to_completion(256, std::time::Duration::from_millis(0), None)?;
        drop(b);
        drop(c);
        self.migrate()
    }

    /// Every row of every table, for copying to or from a shared server.
    pub fn dump(&self) -> DbResult<Dump> {
        let c = self.conn();
        let mut d = Dump::default();
        let mut q = c.prepare("SELECT key, value FROM meta")?;
        d.meta = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        let mut q = c.prepare("SELECT collection, id, version, updated_at, data FROM entities ORDER BY collection, rowid")?;
        d.entities = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<Result<_, _>>()?;
        let mut q = c.prepare("SELECT id, at, data FROM audit ORDER BY seq")?;
        d.audit = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<_, _>>()?;
        let mut q = c.prepare("SELECT key, data FROM singletons")?;
        d.singletons = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        let mut q = c.prepare("SELECT key, value FROM secrets")?;
        d.secrets = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        let mut q = c.prepare("SELECT id, name, mime, size, added_at, data FROM files")?;
        d.files = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))?.collect::<Result<_, _>>()?;
        Ok(d)
    }

    /// Fills a new, empty database from a dump (a backup taken from a shared server).
    pub fn load_dump(&self, d: &Dump) -> DbResult<()> {
        let mut c = self.conn();
        let tx = c.transaction()?;
        for (k, v) in &d.meta {
            tx.execute("INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![k, v])?;
        }
        for (col, id, ver, at, data) in &d.entities {
            tx.execute("INSERT INTO entities (collection, id, version, updated_at, data) VALUES (?1, ?2, ?3, ?4, ?5)", params![col, id, ver, at, data])?;
        }
        for (id, at, data) in &d.audit {
            tx.execute("INSERT INTO audit (id, at, data) VALUES (?1, ?2, ?3)", params![id, at, data])?;
        }
        for (k, data) in &d.singletons {
            tx.execute("INSERT INTO singletons (key, data) VALUES (?1, ?2)", params![k, data])?;
        }
        for (k, v) in &d.secrets {
            tx.execute("INSERT INTO secrets (key, value) VALUES (?1, ?2)", params![k, v])?;
        }
        for (id, name, mime, size, at, data) in &d.files {
            tx.execute("INSERT INTO files (id, name, mime, size, added_at, data) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![id, name, mime, size, at, data])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn info(&self) -> DbResult<DbInfo> {
        let c = self.conn();
        let mut counts = BTreeMap::new();
        {
            let mut s = c.prepare("SELECT collection, COUNT(*) FROM entities GROUP BY collection")?;
            let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            for row in rows {
                let (k, n) = row?;
                counts.insert(k, n);
            }
        }
        counts.insert(AUDIT.to_string(), c.query_row("SELECT COUNT(*) FROM audit", [], |r| r.get(0))?);
        let (files, file_bytes): (i64, i64) = c.query_row("SELECT COUNT(*), COALESCE(SUM(size), 0) FROM files", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let get = |k: &str| -> DbResult<Option<String>> { Ok(c.query_row("SELECT value FROM meta WHERE key = ?1", params![k], |r| r.get(0)).optional()?) };
        let schema_version = get("schema_version")?.and_then(|v| v.parse().ok()).unwrap_or(SCHEMA_VERSION);
        let created_at = get("created_at")?;
        let last_backup_at = get("last_backup_at")?;
        drop(c);
        let size_bytes = std::fs::metadata(&self.path).map(|m| m.len()).unwrap_or(0)
            + std::fs::metadata(self.path.with_extension("db-wal")).map(|m| m.len()).unwrap_or(0);
        Ok(DbInfo { path: self.path.display().to_string(), size_bytes, schema_version, created_at, last_backup_at, counts, files, file_bytes })
    }
}

/// Collections whose records carry no version (alert dismissals and the like): a put just replaces.
pub(crate) fn is_unversioned(collection: &str) -> bool {
    matches!(collection, "alertDismissals" | "alertHandled")
}

/// The "version" field of a record's JSON, if it has one.
pub(crate) fn version_of(json: &str) -> Option<i64> {
    #[derive(Deserialize)]
    struct V {
        version: Option<i64>,
    }
    serde_json::from_str::<V>(json).ok().and_then(|v| v.version)
}

/// Everything as one JSON document, {"collections": {name: [records]}, "singletons": {key: value}},
/// built from the stored JSON text without parsing it. `entities` must be grouped by collection;
/// the audit trail (oldest first) goes in as the "auditLog" collection.
pub(crate) fn json_document(entities: &[(String, String)], audit: &[String], singletons: &[(String, String)]) -> DbResult<String> {
    let size = entities.iter().map(|e| e.1.len() + 1).sum::<usize>() + audit.iter().map(|a| a.len() + 1).sum::<usize>() + 256;
    let mut out = String::with_capacity(size);
    out.push_str("{\"collections\":{");
    let mut current: Option<&str> = None;
    for (col, data) in entities {
        if current != Some(col.as_str()) {
            if current.is_some() {
                out.push_str("],");
            }
            out.push_str(&serde_json::to_string(col)?);
            out.push_str(":[");
            current = Some(col);
        } else {
            out.push(',');
        }
        out.push_str(data);
    }
    if current.is_some() {
        out.push_str("],");
    }
    out.push_str(&serde_json::to_string(AUDIT)?);
    out.push_str(":[");
    out.push_str(&audit.join(","));
    out.push_str("]},\"singletons\":{");
    for (i, (k, data)) in singletons.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&serde_json::to_string(k)?);
        out.push(':');
        out.push_str(data);
    }
    out.push_str("}}");
    Ok(out)
}

/// Every row of the database, table by table (moving data between this PC and a shared server).
#[derive(Default)]
pub struct Dump {
    pub meta: Vec<(String, String)>,
    /// collection, id, version, updated_at, data
    pub entities: Vec<(String, String, Option<i64>, String, String)>,
    /// id, at, data
    pub audit: Vec<(String, String, String)>,
    pub singletons: Vec<(String, String)>,
    pub secrets: Vec<(String, String)>,
    /// id, name, mime, size, added_at, bytes
    pub files: Vec<(String, String, Option<String>, i64, String, Vec<u8>)>,
}

// ---------------------------------------------------------------------------------------------
// Where the data lives: this PC's SQLite file, or a shared PostgreSQL server
// ---------------------------------------------------------------------------------------------

/// Another PC's change, for the screens to merge in (shared server only).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteChange {
    pub collection: String,
    pub id: String,
    /// "put" or "delete" (for "put", `data` is the record as now stored).
    pub op: String,
    pub data: Option<Box<RawValue>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    /// Ask for changes after this next time.
    pub seq: i64,
    pub changes: Vec<RemoteChange>,
    /// Too much changed (or a backup was restored): load everything again.
    pub reload: bool,
}

enum Backend {
    Lite(Lite),
    Pg(crate::pgstore::PgStore),
    /// The shared server couldn't be reached at start-up; every call says why.
    Unavailable(String),
}

/// The database the app works with. Every screen and feature goes through this, wherever it lives.
pub struct Db {
    backend: Backend,
}

macro_rules! each {
    ($self:ident, $b:ident => $e:expr) => {
        match &$self.backend {
            Backend::Lite($b) => $e,
            Backend::Pg($b) => $e,
            Backend::Unavailable(m) => Err(DbError::Invalid(m.clone())),
        }
    };
}

impl Db {
    /// This PC's own database file.
    pub fn open(path: &Path) -> DbResult<Db> {
        Ok(Db { backend: Backend::Lite(Lite::open(path)?) })
    }
    pub fn shared(store: crate::pgstore::PgStore) -> Db {
        Db { backend: Backend::Pg(store) }
    }
    pub fn unavailable(message: String) -> Db {
        Db { backend: Backend::Unavailable(message) }
    }
    /// On a shared server (other PCs change the same data).
    pub fn is_shared(&self) -> bool {
        !matches!(self.backend, Backend::Lite(_))
    }
    /// Where the data is, for the screens: a file path or "server/database".
    pub fn location(&self) -> String {
        match &self.backend {
            Backend::Lite(l) => l.path.display().to_string(),
            Backend::Pg(p) => p.label.clone(),
            Backend::Unavailable(_) => String::new(),
        }
    }
    /// The start-up problem, when the shared server couldn't be reached.
    pub fn unavailable_reason(&self) -> Option<&str> {
        match &self.backend {
            Backend::Unavailable(m) => Some(m),
            _ => None,
        }
    }

    #[allow(dead_code)]
    pub fn meta(&self, key: &str) -> DbResult<Option<String>> {
        each!(self, b => b.meta(key))
    }
    pub fn set_meta(&self, key: &str, value: &str) -> DbResult<()> {
        each!(self, b => b.set_meta(key, value))
    }
    pub fn is_empty(&self) -> DbResult<bool> {
        each!(self, b => b.is_empty())
    }
    pub fn load_json(&self) -> DbResult<String> {
        each!(self, b => b.load_json())
    }
    pub fn commit(&self, changes: &[Change], singletons: &[Singleton]) -> DbResult<CommitResult> {
        each!(self, b => b.commit(changes, singletons))
    }
    pub fn set_secret(&self, key: &str, value: &str) -> DbResult<()> {
        each!(self, b => b.set_secret(key, value))
    }
    pub fn get_secret(&self, key: &str) -> DbResult<Option<String>> {
        each!(self, b => b.get_secret(key))
    }
    pub fn secret_keys(&self, prefix: &str) -> DbResult<Vec<String>> {
        each!(self, b => b.secret_keys(prefix))
    }
    pub fn delete_secret(&self, key: &str) -> DbResult<()> {
        each!(self, b => b.delete_secret(key))
    }
    pub fn put_file(&self, id: &str, name: &str, mime: Option<&str>, bytes: &[u8]) -> DbResult<()> {
        each!(self, b => b.put_file(id, name, mime, bytes))
    }
    pub fn get_file(&self, id: &str) -> DbResult<Option<Vec<u8>>> {
        each!(self, b => b.get_file(id))
    }
    pub fn delete_file(&self, id: &str) -> DbResult<bool> {
        each!(self, b => b.delete_file(id))
    }
    /// A full copy, as a SQLite file (from a shared server too, so any backup opens on any PC).
    pub fn backup_to(&self, dest: &Path) -> DbResult<()> {
        each!(self, b => b.backup_to(dest))
    }
    pub fn restore_from(&self, src: &Path) -> DbResult<()> {
        each!(self, b => b.restore_from(src))
    }
    pub fn info(&self) -> DbResult<DbInfo> {
        each!(self, b => b.info())
    }
    pub fn purge_audit(&self, before: &str) -> DbResult<usize> {
        each!(self, b => b.purge_audit(before))
    }
    /// The latest change number (shared server; 0 on this PC's own file).
    pub fn current_seq(&self) -> DbResult<i64> {
        match &self.backend {
            Backend::Pg(p) => p.current_seq(),
            Backend::Lite(_) => Ok(0),
            Backend::Unavailable(m) => Err(DbError::Invalid(m.clone())),
        }
    }
    /// Other PCs' changes since `seq` (shared server only).
    pub fn changes_since(&self, seq: i64) -> DbResult<Changes> {
        match &self.backend {
            Backend::Pg(p) => p.changes_since(seq),
            Backend::Lite(_) => Ok(Changes { seq, changes: vec![], reload: false }),
            Backend::Unavailable(m) => Err(DbError::Invalid(m.clone())),
        }
    }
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
    fn temp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("cs-test-{}-{name}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(p.with_extension("db-wal"));
        let _ = std::fs::remove_file(p.with_extension("db-shm"));
        p
    }

    #[test]
    fn saves_loads_and_checks_versions() {
        let db = Db::open(&temp("a")).unwrap();
        assert!(db.is_empty().unwrap());
        db.commit(&[put("assets", "CAL-1", None, r#"{"id":"CAL-1","version":1,"name":"Mic"}"#)], &[Singleton { key: "settings".into(), data: RawValue::from_string("{\"k\":2}".into()).unwrap() }]).unwrap();
        assert!(!db.is_empty().unwrap());
        // An edit from version 1 works…
        db.commit(&[put("assets", "CAL-1", Some(1), r#"{"id":"CAL-1","version":2,"name":"Mic 2"}"#)], &[]).unwrap();
        // …a second edit still based on version 1 is refused and nothing in its batch is written.
        let err = db
            .commit(&[put("assets", "CAL-2", None, r#"{"id":"CAL-2","version":1}"#), put("assets", "CAL-1", Some(1), r#"{"id":"CAL-1","version":2,"name":"stale"}"#)], &[])
            .unwrap_err();
        assert!(matches!(err, DbError::Conflict(_)));
        let all: serde_json::Value = serde_json::from_str(&db.load_json().unwrap()).unwrap();
        assert_eq!(all["collections"]["assets"].as_array().unwrap().len(), 1);
        assert_eq!(all["collections"]["assets"][0]["name"], "Mic 2");
        assert_eq!(all["singletons"]["settings"]["k"], 2);
        // A new record with an ID that's taken is refused too.
        assert!(db.commit(&[put("assets", "CAL-1", None, r#"{"id":"CAL-1","version":1}"#)], &[]).is_err());
        // Records without a version (lists like equipment types) can be edited again and again.
        db.commit(&[put("taxonomy", "type-a", None, r#"{"id":"type-a","name":"A"}"#)], &[]).unwrap();
        db.commit(&[put("taxonomy", "type-a", None, r#"{"id":"type-a","name":"A2"}"#)], &[]).unwrap();
    }

    #[test]
    fn audit_is_append_only() {
        let db = Lite::open(&temp("b")).unwrap();
        db.commit(&[put(AUDIT, "AUD-1", None, r#"{"id":"AUD-1"}"#)], &[]).unwrap();
        // Retrying the same entry is harmless.
        db.commit(&[put(AUDIT, "AUD-1", None, r#"{"id":"AUD-1"}"#)], &[]).unwrap();
        assert!(db.commit(&[Change { collection: AUDIT.into(), id: "AUD-1".into(), op: "delete".into(), base_version: None, data: None }], &[]).is_err());
        assert_eq!(db.purge_audit("9999").unwrap(), 1);
        db.commit(&[put(AUDIT, "AUD-2", None, r#"{"id":"AUD-2"}"#)], &[]).unwrap();
        let c = db.conn();
        assert!(c.execute("DELETE FROM audit", []).is_err(), "guard back after a clean-up");
        assert!(c.execute("UPDATE audit SET data = '{}'", []).is_err());
    }

    #[test]
    fn backup_and_restore() {
        let db = Db::open(&temp("c")).unwrap();
        db.commit(&[put("assets", "CAL-1", None, r#"{"id":"CAL-1","version":1}"#)], &[]).unwrap();
        db.put_file("ATT-1", "cert.pdf", Some("application/pdf"), b"%PDF-1.7 test").unwrap();
        let bk = temp("c-backup");
        db.backup_to(&bk).unwrap();
        db.commit(&[put("assets", "CAL-2", None, r#"{"id":"CAL-2","version":1}"#)], &[]).unwrap();
        db.delete_file("ATT-1").unwrap();
        db.restore_from(&bk).unwrap();
        let all: serde_json::Value = serde_json::from_str(&db.load_json().unwrap()).unwrap();
        assert_eq!(all["collections"]["assets"].as_array().unwrap().len(), 1);
        assert_eq!(db.get_file("ATT-1").unwrap().unwrap(), b"%PDF-1.7 test");
        assert!(db.restore_from(Path::new("/nonexistent/nothing.db")).is_err());
    }
}
