//! Backups: whole-database copies (records, audit trail and files) in a folder of the user's
//! choosing, named by date and time. Automatic ones are pruned to the number the user keeps;
//! manual ones and the safety copy taken before a restore are never removed by the app.

use crate::db::{now_text, Db, DbError, DbResult};
use serde::Serialize;
use std::path::{Path, PathBuf};

const PREFIX: &str = "calibration-suite-";

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    /// When it was taken, "YYYY-MM-DD HH:MM:SS".
    pub taken_at: String,
    /// auto, manual or before-restore.
    pub reason: String,
}

fn reason_ok(reason: &str) -> &str {
    match reason {
        "auto" | "manual" | "before-restore" | "before-cleanup" => reason,
        _ => "manual",
    }
}

/// Parses "calibration-suite-20261219-101500-auto.db".
fn parse_name(name: &str) -> Option<(String, String)> {
    let rest = name.strip_prefix(PREFIX)?.strip_suffix(".db")?;
    let (stamp, reason) = match rest.char_indices().nth(15) {
        Some((i, '-')) => (&rest[..i], &rest[i + 1..]),
        _ => (rest, "manual"),
    };
    if stamp.len() != 15 || stamp.as_bytes()[8] != b'-' {
        return None;
    }
    let (d, t) = (&stamp[..8], &stamp[9..]);
    if !d.chars().chain(t.chars()).all(|c| c.is_ascii_digit()) {
        return None;
    }
    // "auto-2": a second backup in the same second.
    let reason = match reason.rsplit_once('-') {
        Some((r, n)) if !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) => r,
        _ => reason,
    };
    Some((format!("{}-{}-{} {}:{}:{}", &d[..4], &d[4..6], &d[6..], &t[..2], &t[2..4], &t[4..]), reason.to_string()))
}

pub fn list(folder: &Path) -> DbResult<Vec<BackupEntry>> {
    let mut out = Vec::new();
    let dir = match std::fs::read_dir(folder) {
        Ok(d) => d,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
        Err(e) => return Err(DbError::Io(e)),
    };
    for entry in dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some((taken_at, reason)) = parse_name(&name) {
            let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            out.push(BackupEntry { name, path: entry.path().display().to_string(), size_bytes, taken_at, reason });
        }
    }
    // Newest first.
    out.sort_by(|a, b| b.taken_at.cmp(&a.taken_at).then(b.name.cmp(&a.name)));
    Ok(out)
}

/// Takes a backup now; for automatic ones, removes the oldest automatic backups beyond `keep`.
pub fn take(db: &Db, folder: &Path, reason: &str, keep: u32) -> DbResult<BackupEntry> {
    let reason = reason_ok(reason);
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let mut path = folder.join(format!("{PREFIX}{stamp}-{reason}.db"));
    // Two in the same second: add a counter rather than overwrite.
    let mut n = 1;
    while path.exists() {
        n += 1;
        path = folder.join(format!("{PREFIX}{stamp}-{reason}-{n}.db"));
    }
    db.backup_to(&path)?;
    db.set_meta("last_backup_at", &now_text())?;
    if reason == "auto" && keep > 0 {
        let autos: Vec<BackupEntry> = list(folder)?.into_iter().filter(|b| b.reason == "auto").collect();
        for old in autos.iter().skip(keep as usize) {
            let _ = std::fs::remove_file(&old.path);
        }
    }
    let size_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let (taken_at, _) = parse_name(&name).unwrap_or((now_text(), reason.to_string()));
    Ok(BackupEntry { name, path: path.display().to_string(), size_bytes, taken_at, reason: reason.to_string() })
}

/// Restores a backup file. A safety copy of the current data is taken first, so a restore can be undone.
pub fn restore(db: &Db, src: &Path, safety_folder: &Path) -> DbResult<BackupEntry> {
    if !src.is_file() {
        return Err(DbError::Invalid("That backup file can't be found.".into()));
    }
    let safety = take(db, safety_folder, "before-restore", 0)?;
    db.restore_from(src)?;
    // The restored copy carries its own (older) "last backup"; the safety copy was just taken.
    db.set_meta("last_backup_at", &safety.taken_at)?;
    Ok(safety)
}

pub fn default_folder(data_dir: &Path) -> PathBuf {
    data_dir.join("backups")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_parse() {
        assert_eq!(parse_name("calibration-suite-20261219-101500-auto.db"), Some(("2026-12-19 10:15:00".into(), "auto".into())));
        assert_eq!(parse_name("calibration-suite-20261219-101500-before-restore.db").map(|x| x.1), Some("before-restore".into()));
        assert_eq!(parse_name("calibration-suite-20261219-101500.db").map(|x| x.1), Some("manual".into()));
        assert_eq!(parse_name("calibration-suite-20261219-101500-auto-3.db").map(|x| x.1), Some("auto".into()));
        assert_eq!(parse_name("notes.db"), None);
        assert_eq!(parse_name("calibration-suite-2026x219-101500-auto.db"), None);
    }

    #[test]
    fn takes_prunes_and_restores() {
        let dir = std::env::temp_dir().join(format!("cs-bk-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = Db::open(&dir.join("main.db")).unwrap();
        let folder = dir.join("backups");
        take(&db, &folder, "manual", 2).unwrap();
        for _ in 0..4 {
            take(&db, &folder, "auto", 2).unwrap();
        }
        let all = list(&folder).unwrap();
        assert_eq!(all.iter().filter(|b| b.reason == "auto").count(), 2, "autos pruned to 2");
        assert_eq!(all.iter().filter(|b| b.reason == "manual").count(), 1, "manual kept");
        assert!(db.meta("last_backup_at").unwrap().is_some());
        let safety = restore(&db, Path::new(&all[0].path), &folder).unwrap();
        assert_eq!(safety.reason, "before-restore");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
