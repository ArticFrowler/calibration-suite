//! Sign-in passwords. Only a salted Argon2id hash of each password is kept, in the database's
//! secrets table, which the screens never read. The screens learn only who has a password and
//! whether a typed one matches.

use crate::db::{Db, DbResult};
use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;

const PREFIX: &str = "pw:";

pub fn set_password(db: &Db, user_id: &str, password: Option<&str>) -> Result<(), String> {
    let key = format!("{PREFIX}{user_id}");
    match password {
        None => db.delete_secret(&key).map_err(|e| e.to_string()),
        Some(pw) => {
            if pw.chars().count() < 8 {
                return Err("Use at least 8 characters.".into());
            }
            let salt = SaltString::generate(&mut OsRng);
            let hash = Argon2::default().hash_password(pw.as_bytes(), &salt).map_err(|e| e.to_string())?.to_string();
            db.set_secret(&key, &hash).map_err(|e| e.to_string())
        }
    }
}

pub fn check(db: &Db, user_id: &str, password: &str) -> bool {
    let Ok(Some(stored)) = db.get_secret(&format!("{PREFIX}{user_id}")) else { return false };
    let Ok(parsed) = PasswordHash::new(&stored) else { return false };
    Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok()
}

/// The users who have a password.
pub fn users_with_password(db: &Db) -> DbResult<Vec<String>> {
    Ok(db.secret_keys(PREFIX)?.into_iter().map(|k| k[PREFIX.len()..].to_string()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_and_check() {
        let dir = std::env::temp_dir().join(format!("cs-auth-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = Db::open(&dir.join("t.db")).unwrap();
        assert!(set_password(&db, "USR-1", Some("short")).is_err());
        set_password(&db, "USR-1", Some("correct horse")).unwrap();
        assert!(check(&db, "USR-1", "correct horse"));
        assert!(!check(&db, "USR-1", "wrong horse!"));
        assert!(!check(&db, "USR-2", "correct horse"));
        assert_eq!(users_with_password(&db).unwrap(), vec!["USR-1".to_string()]);
        // Only the hash is stored.
        let raw = db.get_secret("pw:USR-1").unwrap().unwrap();
        assert!(raw.starts_with("$argon2id$") && !raw.contains("correct"));
        set_password(&db, "USR-1", None).unwrap();
        assert!(!check(&db, "USR-1", "correct horse"));
        assert!(users_with_password(&db).unwrap().is_empty());
    }
}
