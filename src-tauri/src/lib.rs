//! The Rust side of Calibration Suite: the database, files and backups. The screens call these
//! commands through `invoke`; all the calibration rules stay in the TypeScript data layer.

mod api_server;
mod auth;
mod backup;
mod db;
mod ext;
mod keychain;
mod mail;
mod pgstore;
mod sheet;
mod storage;

use backup::BackupEntry;
use db::{Change, CommitResult, Db, DbError, DbInfo, DbResult, Singleton};
use serde::Serialize;
use serde_json::value::RawValue;
use std::path::PathBuf;
use tauri::{Manager, State};

pub(crate) struct AppState {
    pub(crate) db: Db,
    data_dir: PathBuf,
    api: api_server::ApiServer,
}

fn backup_folder(state: &AppState, folder: Option<String>) -> PathBuf {
    match folder.map(|f| f.trim().to_string()).filter(|f| !f.is_empty()) {
        Some(f) => PathBuf::from(f),
        None => backup::default_folder(&state.data_dir),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Loaded {
    /// True on a new install: nothing saved yet.
    fresh: bool,
    /// On a shared server: other PCs change the same data (the screens check for their changes).
    shared: bool,
    /// The change number this load is up to date with (shared server).
    seq: i64,
    path: String,
    default_backup_folder: String,
    data: Box<RawValue>,
}

/// Runs database work off the window's thread (a shared server answers over the network).
async fn off_thread<T: Send + 'static>(app: tauri::AppHandle, f: impl FnOnce(&AppState) -> DbResult<T> + Send + 'static) -> DbResult<T> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<AppState>())).await.map_err(|e| DbError::Invalid(e.to_string()))?
}

/// Everything in the database, for the screens to start from.
#[tauri::command]
async fn db_load(app: tauri::AppHandle) -> DbResult<Loaded> {
    off_thread(app, load).await
}

fn load(state: &AppState) -> DbResult<Loaded> {
    // The change number first: a change made while loading is then picked up again, not missed.
    let seq = state.db.current_seq()?;
    let json = state.db.load_json()?;
    Ok(Loaded {
        shared: state.db.is_shared(),
        seq,
        fresh: state.db.is_empty()?,
        path: state.db.location(),
        default_backup_folder: backup::default_folder(&state.data_dir).display().to_string(),
        data: RawValue::from_string(json).map_err(DbError::Json)?,
    })
}

/// Saves a batch of changes in one transaction (all or nothing).
#[tauri::command]
async fn db_commit(app: tauri::AppHandle, changes: Vec<Change>, singletons: Vec<Singleton>) -> DbResult<CommitResult> {
    off_thread(app, move |s| s.db.commit(&changes, &singletons)).await
}

#[tauri::command]
async fn db_info(app: tauri::AppHandle) -> DbResult<DbInfo> {
    off_thread(app, |s| s.db.info()).await
}

/// History clean-up: removes audit entries written before `before` (the screens remove the rest).
#[tauri::command]
async fn db_purge_audit(app: tauri::AppHandle, before: String) -> DbResult<usize> {
    off_thread(app, move |s| s.db.purge_audit(&before)).await
}

/// Other PCs' changes since `since` (shared server; nothing on this PC's own file).
#[tauri::command]
async fn db_changes(app: tauri::AppHandle, since: i64) -> DbResult<db::Changes> {
    off_thread(app, move |s| s.db.changes_since(since)).await
}

// ----- where the data lives (this PC, or a shared server) -----

#[tauri::command]
fn storage_info(state: State<'_, AppState>) -> storage::StorageInfo {
    let s = storage::read(&state.data_dir);
    storage::StorageInfo {
        has_password: storage::password(&s).is_some(),
        mode: s.mode,
        server: s.server,
        local_path: storage::local_db_path(&state.data_dir).display().to_string(),
        problem: state.db.unavailable_reason().map(String::from),
    }
}

/// Tries a server: its version and whether it already holds data. The stored password is used when none is typed.
#[tauri::command]
async fn storage_test(app: tauri::AppHandle, server: pgstore::ServerConfig, password: Option<String>) -> Result<pgstore::ProbeResult, String> {
    let data_dir = app.state::<AppState>().data_dir.clone();
    let pw = password.filter(|p| !p.is_empty()).or_else(|| storage::password(&storage::read(&data_dir))).unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || pgstore::probe(&server, &pw)).await.map_err(|e| e.to_string())?
}

/// Switches this PC to a shared server, then restarts. With `copy_local`, this PC's data is copied
/// up first (the server must be empty unless `replace` says to overwrite what it holds).
#[tauri::command]
async fn storage_use_server(app: tauri::AppHandle, server: pgstore::ServerConfig, password: Option<String>, copy_local: bool, replace: bool) -> Result<(), String> {
    let data_dir = app.state::<AppState>().data_dir.clone();
    let mut cfg = storage::read(&data_dir);
    let pw = password.filter(|p| !p.is_empty()).or_else(|| storage::password(&cfg)).ok_or("Enter the server password.")?;
    let (srv, pw2, dir2) = (server.clone(), pw.clone(), data_dir.clone());
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let probe = pgstore::probe(&srv, &pw2)?;
        if copy_local {
            if probe.has_data && !replace {
                return Err(format!("The server already holds data ({} records). Use its data, or choose to replace it.", probe.records));
            }
            let store = pgstore::PgStore::open(&srv, pw2, "setup".into()).map_err(|e| e.to_string())?;
            store.restore_from(&storage::local_db_path(&dir2)).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    cfg.mode = "server".into();
    cfg.server = Some(server);
    storage::store_password(&mut cfg, &pw);
    storage::write(&data_dir, &cfg)?;
    app.restart();
}

/// Goes back to this PC's own database file (left as it was), then restarts.
#[tauri::command]
fn storage_use_local(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let mut cfg = storage::read(&state.data_dir);
    cfg.mode = "local".into();
    storage::write(&state.data_dir, &cfg)?;
    app.restart();
}

/// Starts the app again (after the server comes back, say).
#[tauri::command]
fn app_restart(app: tauri::AppHandle) {
    app.restart();
}

/// Stores an uploaded file. The bytes come as the raw request body; its ID, name and type as headers.
#[tauri::command]
fn file_put(state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> DbResult<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(DbError::Invalid("The file's bytes didn't arrive.".into()));
    };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(|s| s.to_string());
    let id = header("x-file-id").ok_or_else(|| DbError::Invalid("The file has no ID.".into()))?;
    let name = header("x-file-name").map(|n| percent_decode(&n)).unwrap_or_else(|| id.clone());
    let mime = header("x-file-mime");
    state.db.put_file(&id, &name, mime.as_deref(), bytes)
}

/// Writes a file the user chose in a Save dialog (exports, certificates). Written next to it first,
/// then swapped in, so a failed save never leaves half a file.
#[tauri::command]
fn file_save(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The file's bytes didn't arrive.".into());
    };
    let path = request.headers().get("x-path").and_then(|v| v.to_str().ok()).map(percent_decode).ok_or("No file name given.")?;
    let path = PathBuf::from(path);
    let tmp = path.with_extension("saving");
    std::fs::write(&tmp, bytes).map_err(|e| format!("Couldn't save {}: {e}", path.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Couldn't save {} (is it open in another program?): {e}", path.display())
    })
}

/// A stored file's bytes.
#[tauri::command]
fn file_get(state: State<'_, AppState>, id: String) -> DbResult<tauri::ipc::Response> {
    match state.db.get_file(&id)? {
        Some(bytes) => Ok(tauri::ipc::Response::new(bytes)),
        None => Err(DbError::Invalid(format!("File {id} isn't in the database."))),
    }
}

#[tauri::command]
fn file_delete(state: State<'_, AppState>, id: String) -> DbResult<bool> {
    state.db.delete_file(&id)
}

#[tauri::command]
async fn backup_now(app: tauri::AppHandle, folder: Option<String>, reason: String, keep: u32) -> DbResult<BackupEntry> {
    off_thread(app, move |s| backup::take(&s.db, &backup_folder(s, folder), &reason, keep)).await
}

#[tauri::command]
fn backup_list(state: State<'_, AppState>, folder: Option<String>) -> DbResult<Vec<BackupEntry>> {
    backup::list(&backup_folder(&state, folder))
}

/// Restores a backup; returns the safety copy taken just before.
#[tauri::command]
async fn backup_restore(app: tauri::AppHandle, path: String, folder: Option<String>) -> DbResult<BackupEntry> {
    off_thread(app, move |s| backup::restore(&s.db, &PathBuf::from(path), &backup_folder(s, folder))).await
}

// ----- other databases (connections) -----

/// Runs a database job on its own thread with its own small runtime (the drivers' futures can't
/// be moved between threads, which Tauri's async commands need).
async fn on_own_thread<T, F, Fut>(f: F) -> Result<T, ext::ExtError>
where
    T: Send + 'static,
    F: FnOnce() -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<T, ext::ExtError>>,
{
    tauri::async_runtime::spawn_blocking(move || {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|e| ext::ExtError(e.to_string()))?;
        rt.block_on(f())
    })
    .await
    .map_err(|e| ext::ExtError(e.to_string()))?
}

/// The password: typed in (testing a new connection) or the stored one for this connection.
fn password_for(state: &AppState, connection_id: &Option<String>, password: Option<String>) -> Option<String> {
    password.filter(|p| !p.is_empty()).or_else(|| connection_id.as_deref().and_then(|id| ext::get_password(&state.db, id)))
}

/// Tries the mail server with its saved (or a just-typed) password.
#[tauri::command]
async fn mail_test(state: State<'_, AppState>, spec: mail::SmtpSpec, password: Option<String>) -> Result<(), ext::ExtError> {
    let pw = password_for(&state, &Some("smtp".into()), password);
    on_own_thread(move || async move { mail::test(&spec, pw).await.map_err(ext::ExtError) }).await
}

/// Opens a mailto: link in the user's mail app (a draft they look over and send). Only mailto: links.
#[tauri::command]
fn open_mailto(url: String) -> Result<(), String> {
    if !url.starts_with("mailto:") || url.contains(['\n', '\r', '"']) {
        return Err("Only email links can be opened.".into());
    }
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).spawn();
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let r = std::process::Command::new("xdg-open").arg(&url).spawn();
    r.map(|_| ()).map_err(|e| format!("Couldn't open your mail app: {e}"))
}

/// Sends the due-gauge emails.
#[tauri::command]
async fn mail_send(state: State<'_, AppState>, spec: mail::SmtpSpec, mails: Vec<mail::OutMail>) -> Result<mail::SendResult, ext::ExtError> {
    let pw = password_for(&state, &Some("smtp".into()), None);
    on_own_thread(move || async move { mail::send(&spec, pw, &mails).await.map_err(ext::ExtError) }).await
}

#[tauri::command]
async fn ext_test(state: State<'_, AppState>, spec: ext::ConnSpec, connection_id: Option<String>, password: Option<String>) -> Result<String, ext::ExtError> {
    if spec.kind == "spreadsheet" {
        return tauri::async_runtime::spawn_blocking(move || sheet::describe(&spec.file)).await.map_err(|e| ext::ExtError(e.to_string()))?;
    }
    let pw = password_for(&state, &connection_id, password);
    on_own_thread(move || async move {
        let mut c = ext::connect(&spec, pw).await?;
        ext::describe(&mut c).await
    })
    .await
}

#[tauri::command]
async fn ext_tables(state: State<'_, AppState>, spec: ext::ConnSpec, connection_id: Option<String>, password: Option<String>) -> Result<Vec<ext::TableInfo>, ext::ExtError> {
    if spec.kind == "spreadsheet" {
        return tauri::async_runtime::spawn_blocking(move || sheet::tables(&spec.file)).await.map_err(|e| ext::ExtError(e.to_string()))?;
    }
    let pw = password_for(&state, &connection_id, password);
    on_own_thread(move || async move {
        let mut c = ext::connect(&spec, pw).await?;
        ext::tables(&mut c).await
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn ext_read(
    state: State<'_, AppState>,
    spec: ext::ConnSpec,
    connection_id: Option<String>,
    schema: Option<String>,
    table: Option<String>,
    columns: Option<Vec<String>>,
    sql: Option<String>,
    limit: Option<usize>,
) -> Result<ext::RowsResult, ext::ExtError> {
    let pw = password_for(&state, &connection_id, None);
    let limit = limit.unwrap_or(50_000).clamp(1, 500_000);
    if spec.kind == "spreadsheet" {
        if sql.as_deref().is_some_and(|q| !q.trim().is_empty()) {
            return Err(ext::ExtError("Queries are for databases; pick a sheet instead.".into()));
        }
        let Some(t) = table else { return Err(ext::ExtError("Pick a sheet.".into())) };
        return tauri::async_runtime::spawn_blocking(move || sheet::read_table(&spec.file, &t, columns.as_deref(), limit)).await.map_err(|e| ext::ExtError(e.to_string()))?;
    }
    on_own_thread(move || async move {
        let mut c = ext::connect(&spec, pw).await?;
        match (sql.filter(|s| !s.trim().is_empty()), table) {
            (Some(q), _) => ext::run_select(&mut c, &q, limit).await,
            (None, Some(t)) => ext::read_table(&mut c, schema.as_deref(), &t, columns.as_deref(), limit).await,
            (None, None) => Err(ext::ExtError("Pick a table or write a query.".into())),
        }
    })
    .await
}

#[tauri::command]
async fn ext_write(state: State<'_, AppState>, spec: ext::ConnSpec, connection_id: Option<String>, request: ext::WriteRequest) -> Result<ext::WriteResult, ext::ExtError> {
    if spec.kind == "spreadsheet" {
        return tauri::async_runtime::spawn_blocking(move || sheet::write(&spec.file, &request)).await.map_err(|e| ext::ExtError(e.to_string()))?;
    }
    let pw = password_for(&state, &connection_id, None);
    on_own_thread(move || async move {
        let mut c = ext::connect(&spec, pw).await?;
        ext::write(&mut c, &request).await
    })
    .await
}

/// Stores a connection's password; says where ("keyring" or "database").
#[tauri::command]
fn ext_set_password(state: State<'_, AppState>, connection_id: String, password: String) -> Result<&'static str, ext::ExtError> {
    ext::set_password(&state.db, &connection_id, &password)
}

#[tauri::command]
fn ext_has_password(state: State<'_, AppState>, connection_id: String) -> bool {
    ext::get_password(&state.db, &connection_id).is_some()
}

#[tauri::command]
fn ext_forget_password(state: State<'_, AppState>, connection_id: String) {
    ext::forget_password(&state.db, &connection_id)
}

#[tauri::command]
fn api_start(app: tauri::AppHandle, state: State<'_, AppState>, port: u16, lan: bool) -> Result<api_server::ApiStatus, String> {
    state.api.start(app.clone(), port, lan)
}

#[tauri::command]
fn api_stop(state: State<'_, AppState>) -> api_server::ApiStatus {
    state.api.stop();
    state.api.status()
}

#[tauri::command]
fn api_status(state: State<'_, AppState>) -> api_server::ApiStatus {
    state.api.status()
}

/// Makes a new key for this key ID and returns it, the only time it's ever shown.
#[tauri::command]
fn api_create_key(state: State<'_, AppState>, key_id: String) -> Result<String, String> {
    api_server::create_key(&state.db, &key_id)
}

#[tauri::command]
fn api_revoke_key(state: State<'_, AppState>, key_id: String) -> DbResult<()> {
    api_server::revoke_key(&state.db, &key_id)
}

/// The window's answer to an API request.
#[tauri::command]
fn api_reply(state: State<'_, AppState>, id: u64, status: u16, body: String) {
    state.api.reply(id, status, body)
}

#[tauri::command]
fn auth_password_users(state: State<'_, AppState>) -> DbResult<Vec<String>> {
    auth::users_with_password(&state.db)
}

#[tauri::command]
fn auth_set_password(state: State<'_, AppState>, user_id: String, password: Option<String>) -> Result<(), String> {
    auth::set_password(&state.db, &user_id, password.as_deref())
}

#[tauri::command]
fn auth_check(state: State<'_, AppState>, user_id: String, password: String) -> bool {
    auth::check(&state.db, &user_id, &password)
}

pub(crate) fn percent_decode(s: &str) -> String {
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        // (No let-chains, so it builds on older Rust too.)
        let pair = match (bytes[i], bytes.get(i + 1), bytes.get(i + 2)) {
            (b'%', Some(&h), Some(&l)) => hex(h).zip(hex(l)),
            _ => None,
        };
        if let Some((h, l)) = pair {
            out.push(h * 16 + l);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let cfg = storage::read(&data_dir);
            let db = match (cfg.mode.as_str(), &cfg.server) {
                ("server", Some(server)) => {
                    // A tag for this run's saves, so its own changes aren't sent back to it.
                    let origin = format!("{:x}-{:x}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
                    match pgstore::PgStore::open(server, storage::password(&cfg).unwrap_or_default(), origin) {
                        Ok(store) => Db::shared(store),
                        Err(e) => Db::unavailable(format!("Couldn't reach the shared database at {}: {e}", server.label())),
                    }
                }
                _ => Db::open(&storage::local_db_path(&data_dir)).map_err(|e| e.to_string())?,
            };
            app.manage(AppState { db, data_dir, api: Default::default() });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db_load, db_commit, db_info, db_changes, db_purge_audit, storage_info, storage_test, storage_use_server, storage_use_local, app_restart, file_save, file_put, file_get, file_delete, backup_now, backup_list, backup_restore,
            ext_test, ext_tables, ext_read, ext_write, ext_set_password, ext_has_password, ext_forget_password, mail_test, mail_send, open_mailto,
            auth_password_users, auth_set_password, auth_check,
            api_start, api_stop, api_status, api_create_key, api_revoke_key, api_reply
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_file_names() {
        assert_eq!(super::percent_decode("Cert%20%23123%20%C2%B5in.pdf"), "Cert #123 µin.pdf");
        assert_eq!(super::percent_decode("plain.pdf"), "plain.pdf");
        assert_eq!(super::percent_decode("bad%2"), "bad%2");
        assert_eq!(super::percent_decode("%µ%zz"), "%µ%zz");
    }
}
