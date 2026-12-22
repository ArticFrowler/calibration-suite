//! The local API: a small HTTP server so other programs (a company system, a script, a shop-floor
//! terminal) can read and change data in Calibration Suite.
//!
//! Every request needs an API key (`Authorization: Bearer <key>` or `X-API-Key: <key>`). A key
//! belongs to a user and acts with that user's role, so it can only see and change what that
//! user could. Only a SHA-256 hash of each key is kept, in the database's secrets table.
//!
//! The server only checks the key and hands the request to the app's data layer (in the window),
//! which applies the same rules, permissions and audit trail as the screens, then sends back its
//! answer. So the API works while the app is open.

use crate::db::{Db, DbResult};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const KEY_PREFIX: &str = "apikey:";
const MAX_BODY: usize = 5 * 1024 * 1024;
const REPLY_WAIT: Duration = Duration::from_secs(30);

pub fn hash_key(key: &str) -> String {
    let d = Sha256::digest(key.trim().as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

/// A new random key ("cs_" and 40 hex characters). Only its hash is stored, under its ID.
pub fn create_key(db: &Db, key_id: &str) -> Result<String, String> {
    use argon2::password_hash::rand_core::{OsRng, RngCore};
    let mut bytes = [0u8; 20];
    OsRng.fill_bytes(&mut bytes);
    let key = format!("cs_{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>());
    db.set_secret(&format!("{KEY_PREFIX}{key_id}"), &hash_key(&key)).map_err(|e| e.to_string())?;
    Ok(key)
}

pub fn revoke_key(db: &Db, key_id: &str) -> DbResult<()> {
    db.delete_secret(&format!("{KEY_PREFIX}{key_id}"))
}

/// Which key this is (its ID), if any.
pub fn key_id_for(db: &Db, key: &str) -> Option<String> {
    let want = hash_key(key);
    let ids = db.secret_keys(KEY_PREFIX).ok()?;
    ids.into_iter().find(|k| db.get_secret(k).ok().flatten().is_some_and(|h| constant_eq(&h, &want))).map(|k| k[KEY_PREFIX.len()..].to_string())
}

fn constant_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ---------------------------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequest {
    pub id: u64,
    pub key_id: String,
    pub method: String,
    pub path: String,
    pub query: HashMap<String, String>,
    pub body: Option<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ApiStatus {
    pub running: bool,
    pub url: Option<String>,
    pub error: Option<String>,
}

struct Running {
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<()>,
    url: String,
}

#[derive(Default)]
pub struct ApiServer {
    running: Mutex<Option<Running>>,
    last_error: Mutex<Option<String>>,
    waiting: Arc<Mutex<HashMap<u64, mpsc::Sender<(u16, String)>>>>,
    next_id: Arc<AtomicU64>,
}

fn json_response(status: u16, body: String) -> tiny_http::Response<std::io::Cursor<Vec<u8>>> {
    let ct = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json; charset=utf-8"[..]).unwrap();
    tiny_http::Response::from_string(body).with_status_code(status).with_header(ct)
}

fn error_body(msg: &str) -> String {
    serde_json::json!({ "error": msg }).to_string()
}

fn parse_query(q: &str) -> HashMap<String, String> {
    q.split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            let dec = |s: &str| crate::percent_decode(&s.replace('+', " "));
            (dec(k), dec(v))
        })
        .collect()
}

impl ApiServer {
    pub fn status(&self) -> ApiStatus {
        let r = self.running.lock().unwrap();
        ApiStatus { running: r.is_some(), url: r.as_ref().map(|x| x.url.clone()), error: self.last_error.lock().unwrap().clone() }
    }

    pub fn stop(&self) {
        if let Some(r) = self.running.lock().unwrap().take() {
            r.stop.store(true, Ordering::SeqCst);
            let _ = r.thread.join();
        }
    }

    /// Starts (or restarts) the server. `lan` listens on every network card; otherwise only this PC can reach it.
    pub fn start(&self, app: AppHandle, port: u16, lan: bool) -> Result<ApiStatus, String> {
        self.stop();
        let addr = format!("{}:{port}", if lan { "0.0.0.0" } else { "127.0.0.1" });
        let server = match tiny_http::Server::http(&addr) {
            Ok(s) => s,
            Err(e) => {
                let msg = format!("Couldn't listen on port {port}: {e}");
                *self.last_error.lock().unwrap() = Some(msg.clone());
                return Err(msg);
            }
        };
        *self.last_error.lock().unwrap() = None;
        let stop = Arc::new(AtomicBool::new(false));
        let (stop2, waiting, next_id) = (stop.clone(), self.waiting.clone(), self.next_id.clone());
        let thread = std::thread::spawn(move || {
            while !stop2.load(Ordering::SeqCst) {
                let req = match server.recv_timeout(Duration::from_millis(300)) {
                    Ok(Some(r)) => r,
                    Ok(None) => continue,
                    Err(_) => break,
                };
                let (app, waiting, next_id) = (app.clone(), waiting.clone(), next_id.clone());
                // Each request on its own thread, so a slow one doesn't hold up the rest.
                std::thread::spawn(move || handle(app, req, waiting, next_id));
            }
        });
        let url = format!("http://{}:{port}/api/v1", if lan { "<this PC's address>" } else { "127.0.0.1" });
        *self.running.lock().unwrap() = Some(Running { stop, thread, url });
        Ok(self.status())
    }

    /// The window's answer to a request.
    pub fn reply(&self, id: u64, status: u16, body: String) {
        if let Some(tx) = self.waiting.lock().unwrap().remove(&id) {
            let _ = tx.send((status, body));
        }
    }
}

fn handle(app: AppHandle, mut req: tiny_http::Request, waiting: Arc<Mutex<HashMap<u64, mpsc::Sender<(u16, String)>>>>, next_id: Arc<AtomicU64>) {
    let header = |name: &'static str| req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str().to_string());
    let key = header("X-API-Key").or_else(|| header("Authorization").and_then(|v| v.strip_prefix("Bearer ").map(|s| s.trim().to_string())));
    let Some(key) = key.filter(|k| !k.is_empty()) else {
        let _ = req.respond(json_response(401, error_body("Send your API key as \"Authorization: Bearer <key>\" or \"X-API-Key: <key>\".")));
        return;
    };
    let found = {
        let state = app.state::<crate::AppState>();
        key_id_for(&state.db, &key)
    };
    let Some(key_id) = found else {
        // A short pause makes guessing keys slow.
        std::thread::sleep(Duration::from_millis(400));
        let _ = req.respond(json_response(401, error_body("That API key isn't valid (or was revoked).")));
        return;
    };
    let method = req.method().as_str().to_uppercase();
    let (path, query) = match req.url().split_once('?') {
        Some((p, q)) => (p.to_string(), parse_query(q)),
        None => (req.url().to_string(), HashMap::new()),
    };
    let mut body = None;
    if matches!(method.as_str(), "POST" | "PUT" | "PATCH") {
        let mut buf = Vec::new();
        let n = req.as_reader().take(MAX_BODY as u64 + 1).read_to_end(&mut buf);
        if n.is_err() || buf.len() > MAX_BODY {
            let _ = req.respond(json_response(413, error_body("The request body is too big (5 MB at most).")));
            return;
        }
        body = Some(String::from_utf8_lossy(&buf).into_owned());
    }
    let id = next_id.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = mpsc::channel();
    waiting.lock().unwrap().insert(id, tx);
    let sent = app.emit("api-request", ApiRequest { id, key_id, method, path: crate::percent_decode(&path), query, body });
    let answer = if sent.is_err() { None } else { rx.recv_timeout(REPLY_WAIT).ok() };
    waiting.lock().unwrap().remove(&id);
    let _ = match answer {
        Some((status, body)) => req.respond(json_response(status, body)),
        None => req.respond(json_response(503, error_body("Calibration Suite didn't answer. Is the app open and signed in?"))),
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_hashed_and_found() {
        let dir = std::env::temp_dir().join(format!("cs-api-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("t.db")).unwrap();
        let k1 = create_key(&db, "KEY-1").unwrap();
        let k2 = create_key(&db, "KEY-2").unwrap();
        assert!(k1.starts_with("cs_") && k1.len() == 43 && k1 != k2);
        assert_eq!(key_id_for(&db, &k2).as_deref(), Some("KEY-2"));
        assert_eq!(key_id_for(&db, &format!(" {k1} ")).as_deref(), Some("KEY-1"));
        assert_eq!(key_id_for(&db, "cs_nope"), None);
        assert!(!db.get_secret("apikey:KEY-1").unwrap().unwrap().contains(&k1[3..]));
        revoke_key(&db, "KEY-1").unwrap();
        assert_eq!(key_id_for(&db, &k1), None);
        assert_eq!(parse_query("status=Due+Soon&q=a%2Fb&x"), HashMap::from([("status".into(), "Due Soon".into()), ("q".into(), "a/b".into()), ("x".into(), "".into())]));
    }
}
