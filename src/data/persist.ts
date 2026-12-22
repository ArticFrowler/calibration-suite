/**
 * Keeps the data in the desktop app's database (step 15).
 *
 * At start-up the whole database is loaded into the store. After that, every change the data
 * layer makes is compared with the last saved state (records are replaced, never mutated, so an
 * unchanged record is the same object) and only what changed is sent to the Rust side, as one
 * batch written in one transaction. Each record carries the version it was loaded at; a save that
 * would overwrite someone else's newer copy is refused, and the screens reload from the database.
 *
 * In a plain browser (development, tests) there is no database: the example data stays in memory.
 */
import { invoke } from "@tauri-apps/api/core";
import { DbState, emptyState, exampleState, getState, replaceState, subscribe, update } from "./store";
import { SEED_SETTINGS } from "../mocks/seed";
import type { Role, User } from "../types/metrology";
import { can, roleIdOf, withLaterPermissions } from "./permissions";
import { loadPasswordUsers } from "./auth";
import { purgeHistory, type PurgeResult } from "./api";

export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** How a collection's records are told apart. Template history keeps every revision under the template's ID. */
const KEYS: Partial<Record<keyof DbState, (x: Record<string, unknown>) => string>> = {
  records: (x) => String(x.recordId),
  templateHistory: (x) => `${x.id}@${x.revision}`,
  alertDismissals: (x) => String(x.key),
  alertHandled: (x) => String(x.key),
};
const keyOf = (col: keyof DbState, x: Record<string, unknown>) => (KEYS[col] ?? ((y) => String(y.id)))(x);
/** One-of-a-kind values, saved whole. */
const SINGLETONS: (keyof DbState)[] = ["settings", "currentUserId"];

interface Change {
  collection: string;
  id: string;
  op: "put" | "delete";
  baseVersion: number | null;
  data?: unknown;
}

/** What changed from one state to the next, as save instructions. */
export function diffStates(prev: DbState, next: DbState): { changes: Change[]; singletons: { key: string; data: unknown }[] } {
  const changes: Change[] = [];
  for (const col of Object.keys(next) as (keyof DbState)[]) {
    const a = prev[col];
    const b = next[col];
    if (a === b || !Array.isArray(b)) continue;
    const before = new Map<string, Record<string, unknown>>();
    for (const x of (Array.isArray(a) ? a : []) as unknown as Record<string, unknown>[]) before.set(keyOf(col, x), x);
    const seen = new Set<string>();
    for (const x of b as unknown as Record<string, unknown>[]) {
      const id = keyOf(col, x);
      seen.add(id);
      const old = before.get(id);
      if (old === x) continue;
      const base = old && typeof old.version === "number" ? (old.version as number) : null;
      changes.push({ collection: col, id, op: "put", baseVersion: base, data: x });
    }
    if (col === "auditLog") continue; // never deleted
    for (const [id, old] of before) if (!seen.has(id)) changes.push({ collection: col, id, op: "delete", baseVersion: typeof old.version === "number" ? (old.version as number) : null });
  }
  const singletons = SINGLETONS.filter((k) => prev[k] !== next[k]).map((k) => ({ key: k, data: next[k] }));
  return { changes, singletons };
}

/** Everything in a state as save instructions (a new database). */
function allOf(s: DbState) {
  const empty = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Array.isArray(v) ? [] : undefined])) as unknown as DbState;
  return diffStates(empty, s);
}

/** A state from what the database holds; anything it doesn't have yet (a newer app version's lists, new settings) gets its default. */
function stateFrom(data: { collections: Record<string, unknown[]>; singletons: Record<string, unknown> }): DbState {
  const base = emptyState();
  const s = { ...base } as Record<string, unknown>;
  // Every list starts empty and takes what the database holds.
  for (const [k, v] of Object.entries(base)) if (Array.isArray(v)) s[k] = [];
  for (const [k, v] of Object.entries(data.collections)) if (k in base) s[k] = v;
  if (!(s.users as unknown[]).length) s.users = base.users;
  // Databases from before roles: the starting roles, and each user's old fixed role mapped onto one.
  if (!(s.roles as unknown[]).length) s.roles = base.roles;
  s.roles = (s.roles as Role[]).map(withLaterPermissions);
  s.users = (s.users as User[]).map((u) => (u.roleId ? u : { ...u, roleId: roleIdOf(u) || "ROLE-1" }));
  s.settings = { ...SEED_SETTINGS, ...((data.singletons.settings as object) ?? {}) };
  const users = s.users as { id: string }[];
  const cur = data.singletons.currentUserId ?? lastUser();
  s.currentUserId = typeof cur === "string" && users.some((u) => u.id === cur) ? cur : users[0]?.id ?? base.currentUserId;
  return s as unknown as DbState;
}

// ---------------------------------------------------------------------------------------------
// Status, for the screens
// ---------------------------------------------------------------------------------------------

export interface SaveStatus {
  /** Saving now. */
  busy: boolean;
  /** Last save problem, until the next good save. */
  error?: string;
  lastSavedAt?: string;
  dbPath?: string;
  defaultBackupFolder?: string;
  /** On a shared server. */
  shared?: boolean;
  /** Last time other PCs' changes were taken in, and whether the server answered. */
  lastSyncAt?: string;
  offline?: boolean;
}
let status: SaveStatus = { busy: false };
/** Counts failed saves, so a caller can tell whether its own change was saved. */
let failures = 0;
const statusListeners = new Set<() => void>();
const setStatus = (patch: Partial<SaveStatus>) => {
  status = { ...status, ...patch };
  statusListeners.forEach((l) => l());
};
export const getSaveStatus = () => status;
export const subscribeSaveStatus = (l: () => void) => {
  statusListeners.add(l);
  return () => statusListeners.delete(l);
};
/** Shown when a save fails (the app wires it to a toast). */
let onSaveError: (message: string) => void = () => {};
export const setSaveErrorHandler = (f: (message: string) => void) => {
  onSaveError = f;
};

// ---------------------------------------------------------------------------------------------
// Start-up and saving
// ---------------------------------------------------------------------------------------------

interface Loaded {
  fresh: boolean;
  /** On a shared server: other PCs change the same data. */
  shared: boolean;
  /** The change number the load is up to date with. */
  seq: number;
  path: string;
  defaultBackupFolder: string;
  data: { collections: Record<string, unknown[]>; singletons: Record<string, unknown> };
}

let saved: DbState | null = null;
/** Working on a shared server, and the last of the other PCs' changes taken in. */
let shared = false;
let seq = 0;
/** Who was signed in on this PC (on a shared server, that isn't kept in the shared data). */
const LAST_USER = "calibration-suite.lastUser";
const lastUser = () => {
  try {
    return localStorage.getItem(LAST_USER);
  } catch {
    return null;
  }
};
let chain: Promise<void> = Promise.resolve();
let started = false;

/**
 * Loads the database. Returns "fresh" on a new install, so the app can ask whether to start
 * empty or with the example data (then call startFresh).
 */
export async function loadFromDatabase(): Promise<"loaded" | "fresh" | "browser"> {
  if (!isDesktop) return "browser";
  const r = await invoke<Loaded>("db_load");
  shared = r.shared;
  seq = r.seq;
  setStatus({ dbPath: r.path, defaultBackupFolder: r.defaultBackupFolder, shared: r.shared });
  if (r.fresh) return "fresh";
  const s = stateFrom(r.data);
  await loadPasswordUsers();
  saved = s;
  replaceState(s);
  watch();
  void refreshSystem();
  return "loaded";
}

/** New install: saves the chosen starting data, then carries on as normal. */
export async function startFresh(withExamples: boolean): Promise<void> {
  const s = withExamples ? exampleState() : emptyState();
  const all = allOf(s);
  await invoke("db_commit", { changes: all.changes, singletons: all.singletons });
  saved = s;
  replaceState(s);
  watch();
  void refreshSystem();
}

function watch() {
  if (started) return;
  started = true;
  if (shared) window.setInterval(() => void pollOthers(), 3000);
  let user = getState().currentUserId;
  subscribe(() => {
    const next = getState();
    if (next.currentUserId !== user) {
      user = next.currentUserId;
      try {
        localStorage.setItem(LAST_USER, user);
      } catch {
        /* no storage: sign in again next time */
      }
    }
    if (next === saved) return;
    queueSave();
  });
}

let pending = false;
function queueSave() {
  if (pending) return;
  pending = true;
  // Gather changes made in the same moment into one save.
  queueMicrotask(() => {
    pending = false;
    chain = chain.then(saveNow, saveNow);
  });
}

async function saveNow(): Promise<void> {
  const prev = saved;
  const next = getState();
  if (!prev || prev === next) return;
  const { changes, singletons } = diffStates(prev, next);
  if (!changes.length && !singletons.length) {
    saved = next;
    return;
  }
  setStatus({ busy: true });
  try {
    await invoke("db_commit", { changes, singletons });
    saved = next;
    setStatus({ busy: false, error: undefined, lastSavedAt: new Date().toISOString() });
  } catch (e) {
    const message = String(e);
    failures++;
    setStatus({ busy: false, error: message });
    const clash = /Changed by someone else since it was loaded: (.*)/.exec(message);
    onSaveError(
      clash
        ? `Someone else changed ${clash[1].replace(/^\w+ /, "")} at the same moment, so your change wasn't saved. The latest data is loaded: check it and do it again.`
        : `That change wasn't saved: ${message}. The data was reloaded from the database.`
    );
    await reload();
  }
}

/** Throws away unsaved changes and loads what the database holds. */
export async function reload(): Promise<void> {
  if (!isDesktop) return;
  const r = await invoke<Loaded>("db_load");
  seq = r.seq;
  // Stay signed in as the same person.
  const s = { ...stateFrom(r.data), system: getState().system, currentUserId: getState().currentUserId };
  await loadPasswordUsers();
  saved = s;
  replaceState(s);
  void refreshSystem();
}

/**
 * Runs a change and waits until it's in the database; throws if that save failed (the data has
 * then been reloaded). In the browser preview it just runs the change.
 */
export async function savedOrThrow<T>(work: () => Promise<T>): Promise<T> {
  const before = failures;
  const r = await work();
  if (!isDesktop) return r;
  await flushSaves();
  if (failures !== before) throw new Error(`The change wasn't saved: ${status.error ?? "unknown error"}`);
  return r;
}

/** Waits for saves in progress (before a backup or closing). */
export function flushSaves(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(() => chain.then(resolve, resolve)));
}

// ---------------------------------------------------------------------------------------------
// Shared server: taking in other PCs' changes
// ---------------------------------------------------------------------------------------------

interface RemoteChange {
  collection: string;
  id: string;
  op: "put" | "delete";
  data?: unknown;
}

/** One state with other PCs' changes put in (records replaced, added or removed by key). */
export function mergeRemote(s: DbState, changes: RemoteChange[]): DbState {
  const out = { ...s } as Record<string, unknown>;
  for (const ch of changes) {
    if (ch.collection === "__singleton") {
      if (ch.id === "settings" && ch.op === "put") out.settings = { ...SEED_SETTINGS, ...(ch.data as object) };
      continue;
    }
    const col = ch.collection as keyof DbState;
    const list = out[col];
    if (!Array.isArray(list)) continue;
    const i = list.findIndex((x) => keyOf(col, x as Record<string, unknown>) === ch.id);
    if (ch.op === "delete") {
      if (i >= 0) out[col] = list.filter((_, j) => j !== i);
    } else if (col === "auditLog") {
      if (i < 0) out[col] = [ch.data, ...list];
    } else if (i >= 0) out[col] = list.map((x, j) => (j === i ? ch.data : x));
    else out[col] = [...list, ch.data];
  }
  return out as unknown as DbState;
}

let polling = false;
/** Takes in what other PCs saved since last time. Skipped while this PC is saving. */
async function pollOthers(): Promise<void> {
  if (polling || pending || !saved) return;
  polling = true;
  try {
    // Wait for this PC's own saves first, so its records' versions are current.
    await chain;
    const r = await invoke<{ seq: number; changes: RemoteChange[]; reload: boolean }>("db_changes", { since: seq });
    if (r.reload) {
      await reload();
      notify("Another PC restored a backup or changed a lot: the data was loaded again.");
    } else if (r.changes.length && saved) {
      // Into both the saved copy and the screens' copy, so nothing is sent back.
      const prev = getState();
      const upToDate = prev === saved;
      saved = mergeRemote(saved, r.changes);
      replaceState(upToDate ? saved : mergeRemote(prev, r.changes));
      if (r.changes.some((c) => c.collection === "users")) void loadPasswordUsers();
    }
    seq = r.seq;
    setStatus({ lastSyncAt: new Date().toISOString(), offline: false });
  } catch (e) {
    if (!status.offline) onSaveError(`Can't reach the shared database: ${e}. Changes made here won't save until it's back.`);
    setStatus({ offline: true });
  } finally {
    polling = false;
  }
}

/** Shown when other PCs' changes force a reload (the app wires it to a toast). */
let notify: (message: string) => void = () => {};
export const setInfoHandler = (f: (message: string) => void) => {
  notify = f;
};

// ---------------------------------------------------------------------------------------------
// Files and backups
// ---------------------------------------------------------------------------------------------

export async function storeFile(id: string, file: Blob, name: string): Promise<void> {
  if (!isDesktop) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await invoke("file_put", bytes, { headers: { "x-file-id": id, "x-file-name": encodeURIComponent(name), "x-file-mime": file.type || "application/octet-stream" } });
}

export async function loadFile(id: string): Promise<ArrayBuffer | undefined> {
  if (!isDesktop) return undefined;
  try {
    return await invoke<ArrayBuffer>("file_get", { id });
  } catch {
    return undefined;
  }
}

export interface BackupEntry {
  name: string;
  path: string;
  sizeBytes: number;
  takenAt: string;
  reason: "auto" | "manual" | "before-restore";
}

export interface DbInfo {
  path: string;
  sizeBytes: number;
  schemaVersion: number;
  createdAt?: string;
  lastBackupAt?: string;
  counts: Record<string, number>;
  files: number;
  fileBytes: number;
}

const folderArg = () => getState().settings.backupFolder.trim() || null;

export const dbInfo = () => invoke<DbInfo>("db_info");
export const listBackups = () => invoke<BackupEntry[]>("backup_list", { folder: folderArg() });

/** Taking and restoring backups by hand needs the Backups permission (automatic ones always run). */
function needBackups() {
  if (!can(getState(), "backups")) throw new Error("Your role doesn't allow backups. It needs \"backups\" permission.");
}

export async function backupNow(reason: "manual" | "auto" | "before-cleanup" = "manual"): Promise<BackupEntry> {
  if (reason === "manual") needBackups();
  await flushSaves();
  const b = await invoke<BackupEntry>("backup_now", { folder: folderArg(), reason, keep: Math.max(1, getState().settings.backupKeep) });
  setSystem({ lastBackupAt: b.takenAt });
  return b;
}

/** Notes this PC's database facts in the store (for the backup alert); never saved. */
function setSystem(patch: Partial<NonNullable<DbState["system"]>>) {
  update((db) => ({ ...db, system: { desktop: true, ...db.system, ...patch } }));
}

async function refreshSystem() {
  try {
    const info = await dbInfo();
    setSystem({ lastBackupAt: info.lastBackupAt, createdAt: info.createdAt });
  } catch {
    setSystem({});
  }
}

/** Restores a backup (a safety copy of the current data is taken first), then reloads. */
export async function restoreBackup(path: string): Promise<BackupEntry> {
  needBackups();
  await flushSaves();
  const safety = await invoke<BackupEntry>("backup_restore", { path, folder: folderArg() });
  await reload();
  return safety;
}

/** Takes an automatic backup when the last one is older than the setting allows. */
export async function autoBackupIfDue(): Promise<BackupEntry | null> {
  if (!isDesktop) return null;
  const hours = getState().settings.backupEveryHours;
  if (!(hours > 0)) return null;
  const info = await dbInfo();
  const last = info.lastBackupAt ? Date.parse(info.lastBackupAt.replace(" ", "T")) : 0;
  if (Date.now() - last < hours * 3600_000) return null;
  return backupNow("auto");
}

/**
 * Removes history older than the retention period (Settings › Data and backups). A backup is
 * taken first, so what goes is still in that file. Automatic: once a day when a period is set.
 */
export async function cleanUpHistory(automatic = false): Promise<PurgeResult | null> {
  const s = getState().settings;
  if (!(s.retentionYears > 0)) return null;
  if (automatic && s.lastPurgeAt && Date.now() - Date.parse(s.lastPurgeAt.replace(" ", "T")) < 86_400_000) return null;
  if (isDesktop) await backupNow("before-cleanup");
  const r = await purgeHistory({ automatic });
  if (!r || !isDesktop) return r;
  await flushSaves();
  await invoke("db_purge_audit", { before: `${r.cutoff} 00:00:00` });
  for (const id of r.fileIds) await invoke("file_delete", { id }).catch(() => {});
  return r;
}

/** Opens the system's folder or file picker (desktop only). */
export async function pickPath(opts: { directory: boolean; title: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null> {
  if (!isDesktop) return null;
  const r = await invoke<string | string[] | null>("plugin:dialog|open", { options: { directory: opts.directory, multiple: false, title: opts.title, filters: opts.filters } });
  return Array.isArray(r) ? r[0] ?? null : r;
}
