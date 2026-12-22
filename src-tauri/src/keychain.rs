//! The system keyring (Windows Credential Manager, macOS Keychain, Secret Service on Linux), for
//! passwords the app has to keep: other databases' and the shared server's. Each call says whether
//! it worked, so the caller can fall back to somewhere else when there's no keyring.

const SERVICE: &str = "Calibration Suite";

fn entry(account: &str) -> Option<keyring::Entry> {
    keyring::Entry::new(SERVICE, account).ok()
}

pub fn get(account: &str) -> Option<String> {
    entry(account)?.get_password().ok()
}

/// Stores it and reads it back; false when there's no working keyring.
pub fn set(account: &str, password: &str) -> bool {
    entry(account).is_some_and(|e| e.set_password(password).is_ok() && e.get_password().ok().as_deref() == Some(password))
}

pub fn delete(account: &str) {
    if let Some(e) = entry(account) {
        let _ = e.delete_credential();
    }
}
