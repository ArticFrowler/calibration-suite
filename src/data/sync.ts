/**
 * Runs feeds between Calibration Suite and other databases (desktop app only): reads their rows
 * through the Rust side, plans with utils/sync.ts, and applies what the person approved — their
 * side in one transaction there, ours in one save here, with every asset change audited.
 */
import { invoke } from "@tauri-apps/api/core";
import type { CalibrationAsset, ExternalConnection, SyncFeed, SyncLink } from "../types/metrology";
import { isDesktop, savedOrThrow } from "./persist";
import { getState } from "./store";
import * as api from "./api";
import { buildPlan, fieldDef, idOf, normKey, ourItems, ourValue, Plan, PlanItem, rowsForThem } from "../utils/sync";
import { locationLabel } from "./views";
import { nextSequentialId } from "../utils/ids";

export interface TableInfo {
  schema: string;
  name: string;
  kind: "table" | "view";
  columns: { name: string; dataType: string; nullable: boolean; key: boolean }[];
}
export interface RowsResult {
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
}
export interface WriteResult {
  updated: number;
  inserted: number;
  skipped: number;
  dryRun: boolean;
}

const needDesktop = () => {
  if (!isDesktop) throw new Error("Connections to other databases work in the desktop app, not the browser preview.");
};

/** What the Rust side needs to reach the database (no password). */
export function specOf(c: Pick<ExternalConnection, "kind" | "host" | "port" | "instance" | "database" | "user" | "file" | "encrypt" | "trustCert">) {
  return { kind: c.kind, host: c.host, port: c.port, instance: c.instance, database: c.database, user: c.user, file: c.file, encrypt: c.encrypt, trustCert: c.trustCert };
}

const connById = (id: string) => {
  const c = getState().connections.find((x) => x.id === id);
  if (!c) throw new Error("That connection is gone.");
  return c;
};

/** Tries the connection: the server's description, or why it failed. A typed password is used just for this test. */
export async function testConnection(c: Parameters<typeof specOf>[0], connectionId?: string, password?: string): Promise<string> {
  needDesktop();
  return invoke<string>("ext_test", { spec: specOf(c), connectionId: connectionId ?? null, password: password || null });
}

export async function listTables(c: Parameters<typeof specOf>[0], connectionId?: string, password?: string): Promise<TableInfo[]> {
  needDesktop();
  return invoke<TableInfo[]>("ext_tables", { spec: specOf(c), connectionId: connectionId ?? null, password: password || null });
}

/** Keeps a connection's password in the system keyring; says where it went. */
export async function setPassword(connectionId: string, password: string): Promise<"keyring" | "database"> {
  needDesktop();
  return invoke<"keyring" | "database">("ext_set_password", { connectionId, password });
}
export async function hasPassword(connectionId: string): Promise<boolean> {
  if (!isDesktop) return false;
  return invoke<boolean>("ext_has_password", { connectionId });
}
export async function forgetPassword(connectionId: string): Promise<void> {
  if (!isDesktop) return;
  await invoke("ext_forget_password", { connectionId });
}

/** Their rows for a feed (or a sample of a table). */
export async function readRows(conn: ExternalConnection, src: { schema?: string; table?: string; query?: string }, limit?: number): Promise<RowsResult> {
  needDesktop();
  return invoke<RowsResult>("ext_read", {
    spec: specOf(conn),
    connectionId: conn.id,
    schema: src.schema || null,
    table: src.table || null,
    columns: null,
    sql: src.query || null,
    limit: limit ?? null,
  });
}

export interface Preview {
  feed: SyncFeed;
  plan: Plan;
  truncated: boolean;
  theirCount: number;
}

/** Reads their side and works out what a run would do. Changes nothing. */
export async function previewFeed(feedId: string): Promise<Preview> {
  const db = getState();
  const feed = db.syncFeeds.find((f) => f.id === feedId);
  if (!feed) throw new Error("That feed is gone.");
  const conn = connById(feed.connectionId);
  // A spreadsheet sheet that isn't there yet (sending out to a new file or sheet) reads as empty.
  const r =
    conn.kind === "spreadsheet" && feed.table && !(await listTables(conn, conn.id)).some((t) => t.name.toLowerCase() === feed.table!.toLowerCase())
      ? { rows: [], columns: [], truncated: false }
      : await readRows(conn, feed);
  const plan = buildPlan(getState(), feed, r.rows, getState().syncLinks);
  return { feed, plan, truncated: r.truncated, theirCount: r.rows.length };
}

// ---------------------------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------------------------

/** Our ID for one of their list names, creating it when the feed allows. */
async function resolveLookup(feed: SyncFeed, field: string, name: string, warnings: string[]): Promise<Record<string, unknown>> {
  const db = getState();
  const want = name.trim().toLowerCase();
  const def = fieldDef(feed.entity, field);
  switch (def?.lookup) {
    case "type": {
      for (const t of db.taxonomy) {
        const sub = t.subtypes.find((s) => s.name.toLowerCase() === want);
        if (sub) return { typeId: t.id, subtypeId: sub.id };
      }
      const t = db.taxonomy.find((x) => x.name.toLowerCase() === want);
      if (t) return { typeId: t.id, subtypeId: t.subtypes.find((s) => s.active !== false)?.id ?? "" };
      const under = feed.defaults.typeId ?? db.taxonomy.find((x) => x.active !== false)?.id;
      if (feed.createMissingLists && under) {
        const sub = await api.ensureSubtype(under, name.trim());
        if (sub) return { typeId: under, subtypeId: sub };
      }
      warnings.push(`Type "${name}" isn't one of ours`);
      return {};
    }
    case "location": {
      const hit = db.locations.find((l) => l.active && (locationLabel(db.locations, l.id).toLowerCase() === want || l.name.toLowerCase() === want));
      if (hit) return { [field]: hit.id };
      if (feed.createMissingLists) return { [field]: await api.ensureLocation(name.trim()) };
      warnings.push(`Location "${name}" isn't one of ours`);
      return {};
    }
    case "department": {
      const hit = db.departments.find((d) => d.name.toLowerCase() === want);
      if (hit) return { [field]: hit.id };
      if (feed.createMissingLists) return { [field]: await api.ensureDepartment(name.trim()) };
      warnings.push(`Department "${name}" isn't one of ours`);
      return {};
    }
    case "person": {
      const hit = db.people.find((p) => p.name.toLowerCase() === want);
      if (hit) return { [field]: hit.id };
      if (feed.createMissingLists) return { [field]: await api.ensurePerson(name.trim()) };
      warnings.push(`Person "${name}" isn't one of ours`);
      return {};
    }
  }
  return {};
}

/** Our fields from the changes going our way. */
async function patchFrom(feed: SyncFeed, item: PlanItem, warnings: string[]): Promise<Partial<CalibrationAsset>> {
  const patch: Record<string, unknown> = {};
  for (const c of item.changes) {
    if (c.winner !== "theirs" || c.theirs === undefined) continue;
    const def = fieldDef(feed.entity, c.field);
    if (!def || def.readOnly) continue;
    if (def.lookup) Object.assign(patch, await resolveLookup(feed, c.field, c.theirs, warnings));
    else if (def.transform === "number" || def.transform === "money" || def.transform === "interval") patch[c.field] = Number(c.theirs);
    else if (def.transform === "bool") patch[c.field] = c.theirs === "true";
    else if (feed.entity === "assets" && c.field === "calibrationProvider") patch[c.field] = /^(in|internal|in.?house|ours)/i.test(c.theirs) ? "Internal" : "External";
    else patch[c.field] = c.theirs;
  }
  return patch as Partial<CalibrationAsset>;
}

export interface RunResult {
  createdHere: number;
  updatedHere: number;
  written: WriteResult | null;
  warnings: string[];
  summary: string;
}

/**
 * Applies the chosen items of a preview: first their side (one transaction there; if it fails,
 * nothing here changes), then ours (one save, audited), then the memory of both sides.
 */
export async function applyPreview(p: Preview, chosenKeys: Set<string>): Promise<RunResult> {
  needDesktop();
  const feed = getState().syncFeeds.find((f) => f.id === p.feed.id);
  if (!feed || feed.version !== p.feed.version) throw new Error("The feed was changed since the preview: preview it again.");
  const conn = connById(feed.connectionId);
  const items = p.plan.items.filter((i) => chosenKeys.has(i.key));
  const warnings: string[] = [];

  // 1. Their side.
  let written: WriteResult | null = null;
  const theirRows = rowsForThem(feed, items);
  if (theirRows.length) {
    if (!feed.table) throw new Error("This feed reads a query, so it can't write: pick a table.");
    written = await invoke<WriteResult>("ext_write", {
      spec: specOf(conn),
      connectionId: conn.id,
      request: { schema: feed.schema || null, table: feed.table, keyColumns: [feed.keyColumn], rows: theirRows, insertMissing: feed.addThere, dryRun: false },
    });
  }

  // 2. Ours.
  const changes: api.SyncAssetChange[] = [];
  const listChanges: api.SyncListChange[] = [];
  if (feed.entity !== "assets" && feed.entity !== "records") {
    for (const i of items) {
      if (i.kind === "add-here") {
        const patch = (await patchFrom(feed, i, warnings)) as Record<string, unknown>;
        patch[feed.keyField] = i.key;
        listChanges.push({ kind: "create", patch });
      } else if ((i.kind === "update" || i.kind === "conflict") && i.ourId && i.changes.some((c) => c.winner === "theirs")) {
        listChanges.push({ kind: "update", id: i.ourId, patch: (await patchFrom(feed, i, warnings)) as Record<string, unknown> });
      }
    }
  }
  if (feed.entity === "assets") {
    const taken = new Set(getState().assets.map((a) => a.id.toLowerCase()));
    for (const i of items) {
      if (i.kind === "add-here") {
        const patch = await patchFrom(feed, i, warnings);
        let id = feed.keyField === "id" ? i.key : "";
        if (!id || taken.has(id.toLowerCase())) id = nextSequentialId("CAL-", [...getState().assets.map((a) => a.id), ...changes.map((c) => c.assetId)]);
        if (feed.keyField !== "id") (patch as Record<string, unknown>)[feed.keyField] = i.key;
        taken.add(id.toLowerCase());
        changes.push({ kind: "create", assetId: id, patch });
      } else if ((i.kind === "update" || i.kind === "conflict") && i.ourId && i.changes.some((c) => c.winner === "theirs")) {
        changes.push({ kind: "update", assetId: i.ourId, patch: await patchFrom(feed, i, warnings) });
      }
    }
  }

  // 3. What both sides now hold, for the next run.
  const at = new Date().toISOString();
  const links: SyncLink[] = [];
  const oldLinks = new Map(getState().syncLinks.filter((l) => l.feedId === feed.id).map((l) => [normKey(l.key), l]));
  for (const i of p.plan.items) {
    if (!chosenKeys.has(i.key) && i.kind !== "same") continue;
    if (i.kind === "only-here" || i.kind === "only-there") continue;
    const before = oldLinks.get(normKey(i.key));
    const values: Record<string, string> = { ...(before?.values ?? {}) };
    for (const m of feed.mappings) {
      const c = i.changes.find((x) => x.field === m.field);
      if (!c) continue;
      const v = c.winner === "theirs" ? c.theirs : c.winner === "ours" ? c.ours : undefined;
      if (v !== undefined) values[m.field] = v;
    }
    const ourId = i.ourId ?? changes.find((c) => c.kind === "create" && (c.assetId === i.key || (c.patch as Record<string, unknown>)[feed.keyField] === i.key))?.assetId ?? i.key;
    links.push({ id: `${feed.id}|${normKey(i.key)}`, feedId: feed.id, key: i.key, ourId, values, at });
  }

  const res = await savedOrThrow(() => api.applySyncRun({ feedId: feed.id, changes, listChanges, links, summary: "" }));
  // New list items: link them to what was made (matched by the key field's value).
  const made = getState();
  const linked = links.map((l) => {
    if (!listChanges.length || ourItems(made, feed.entity).some((x) => idOf(feed.entity, x) === l.ourId)) return l;
    const hit = ourItems(made, feed.entity).find((x) => normKey(ourValue(made, feed.entity, x, feed.keyField)) === normKey(l.key));
    return hit ? { ...l, ourId: idOf(feed.entity, hit) } : l;
  });
  // Every other field both sides now share; a conflict left alone stays unknown, so it's asked again.
  const db = getState();
  const open = new Map(p.plan.items.map((i) => [normKey(i.key), new Set(i.changes.filter((c) => !c.winner).map((c) => c.field))]));
  const fixed = linked.map((l) => {
    const item = ourItems(db, feed.entity).find((x) => idOf(feed.entity, x) === l.ourId);
    if (!item) return l;
    const values = { ...l.values };
    for (const m of feed.mappings) {
      const v = ourValueSafe(feed, item, m.field);
      if (v !== undefined && values[m.field] === undefined && !open.get(normKey(l.key))?.has(m.field)) values[m.field] = v;
    }
    return { ...l, values };
  });
  const done: string[] = [];
  if (res.created) done.push(`${res.created} added here`);
  if (res.updated) done.push(`${res.updated} updated here`);
  if (written?.inserted) done.push(`${written.inserted} added there`);
  if (written?.updated) done.push(`${written.updated} updated there`);
  const summary = done.length ? done.join(" · ") : "Nothing changed";
  await savedOrThrow(() => api.applySyncRun({ feedId: feed.id, changes: [], links: fixed, summary }));
  return { createdHere: res.created, updatedHere: res.updated, written, warnings: [...new Set(warnings)], summary };
}

function ourValueSafe(feed: SyncFeed, item: Parameters<typeof ourValue>[2], field: string) {
  try {
    return ourValue(getState(), feed.entity, item, field);
  } catch {
    return undefined;
  }
}
