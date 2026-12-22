/**
 * Sign-in passwords.
 *
 * In the desktop app the Rust side keeps only a salted Argon2 hash of each password, in the
 * database's private secrets table (never in the data the screens or connections can read). The
 * screens only learn whether a user has a password and whether a typed one matches.
 *
 * In a plain browser (development, tests) passwords are kept hashed in memory and forgotten on
 * reload.
 */
import { invoke } from "@tauri-apps/api/core";

const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Users who have a password, kept up to date as passwords change. */
let withPassword = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export const subscribePasswords = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const hasPassword = (userId: string) => withPassword.has(userId);
export const passwordUsers = () => withPassword;

/** Browser stand-in: SHA-256 of salt + password, in memory. */
const memory = new Map<string, { salt: string; hash: string }>();
async function sha(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Reads which users have passwords (at start-up and after a restore). */
export async function loadPasswordUsers(): Promise<void> {
  if (!isDesktop) return;
  withPassword = new Set(await invoke<string[]>("auth_password_users"));
  changed();
}

/** Sets a user's password, or with null, removes it (then anyone can pick that user). */
export async function storePassword(userId: string, password: string | null): Promise<void> {
  if (isDesktop) await invoke("auth_set_password", { userId, password });
  else if (password === null) memory.delete(userId);
  else {
    const salt = crypto.randomUUID();
    memory.set(userId, { salt, hash: await sha(salt + password) });
  }
  const next = new Set(withPassword);
  if (password === null) next.delete(userId);
  else next.add(userId);
  withPassword = next;
  changed();
}

export async function checkPassword(userId: string, password: string): Promise<boolean> {
  if (isDesktop) return invoke<boolean>("auth_check", { userId, password });
  const m = memory.get(userId);
  return !!m && m.hash === (await sha(m.salt + password));
}

/** Rules for a new password. Returns a problem, or null when it's fine. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 8) return "Use at least 8 characters.";
  if (pw.trim() !== pw) return "Don't start or end it with a space.";
  return null;
}
