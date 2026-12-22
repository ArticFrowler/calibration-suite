//! Where this PC keeps its data: its own SQLite file (the default), or a shared PostgreSQL server
//! that several PCs use together. The choice is this PC's own setting, kept in `storage.json` in
//! the app's data folder (not in the database, which is what it chooses). The server password goes
//! in the system keyring; only where there is none is it kept in that file.

use crate::pgstore::ServerConfig;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const FILE: &str = "storage.json";
const ACCOUNT: &str = "shared-database";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Storage {
    /// "local" or "server".
    #[serde(default = "local")]
    pub mode: String,
    pub server: Option<ServerConfig>,
    /// Only where the system has no keyring.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

fn local() -> String {
    "local".into()
}

pub fn local_db_path(data_dir: &Path) -> PathBuf {
    data_dir.join("calibration-suite.db")
}

pub fn read(data_dir: &Path) -> Storage {
    std::fs::read_to_string(data_dir.join(FILE)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Storage { mode: local(), ..Default::default() })
}

pub fn write(data_dir: &Path, s: &Storage) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let tmp = data_dir.join("storage.json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, data_dir.join(FILE)).map_err(|e| e.to_string())
}

/// The server password: the keyring's, else the file's.
pub fn password(s: &Storage) -> Option<String> {
    crate::keychain::get(ACCOUNT).or_else(|| s.password.clone())
}

/// Stores the server password; returns where ("keyring" or "file").
pub fn store_password(s: &mut Storage, pw: &str) -> &'static str {
    if crate::keychain::set(ACCOUNT, pw) {
        s.password = None;
        return "keyring";
    }
    s.password = Some(pw.to_string());
    "file"
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub mode: String,
    pub server: Option<ServerConfig>,
    pub has_password: bool,
    pub local_path: String,
    /// The shared server couldn't be reached at start-up.
    pub problem: Option<String>,
}
