import { btn, primary, secondary, quiet } from "../components/ui/buttons";
import { useEffect, useMemo, useState } from "react";
import { ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, CheckCircle2, Database, FolderOpen, Globe, KeyRound, Loader2, Play, Plug, Plus, RefreshCw, Table2, Trash2, Wand2, XCircle } from "lucide-react";
import { useDb } from "../data/hooks";
import * as api from "../data/api";
import { isDesktop, pickPath } from "../data/persist";
import * as sync from "../data/sync";
import { ConnectionKind, ExternalConnection, FieldMapping, SyncDirection, SyncEntity, SyncFeed } from "../types/metrology";
import { Field, Select, TextArea, TextInput, Toggle } from "../components/ui/Field";
import { Modal } from "../components/ui/Modal";
import { useConfirm } from "../components/ui/Confirm";
import { LocalApiPanel } from "../components/LocalApiPanel";
import { notify, withToast } from "../utils/notify";
import { ENTITY_LABELS, fieldDef, KEY_ORDER, PlanItem, PlanKind, sendsOnly, SYNC_FIELDS, suggestMappings } from "../utils/sync";
import { SyncEntity as Entity } from "../types/metrology";

/** A plain value as a person reads it: dollars, months. */
function show(entity: Entity, field: string, v: string | undefined): string {
  if (v === undefined) return "—";
  const t = fieldDef(entity, field)?.transform;
  if (t === "money") return `$${(Number(v) / 100).toFixed(2)}`;
  if (t === "interval") return `${v} month${v === "1" ? "" : "s"}`;
  return v;
}

const KINDS: { value: ConnectionKind; label: string; port?: number }[] = [
  { value: "sqlserver", label: "Microsoft SQL Server", port: 1433 },
  { value: "postgres", label: "PostgreSQL", port: 5432 },
  { value: "mysql", label: "MySQL / MariaDB", port: 3306 },
  { value: "sqlite", label: "SQLite file" },
  { value: "spreadsheet", label: "Spreadsheet (Excel or CSV)" },
];
/** The Local API's entry in the list on the left. */
const API_ID = "__api";
const kindLabel = (k: ConnectionKind) => KINDS.find((x) => x.value === k)?.label ?? k;

const DIRS: { value: SyncDirection; label: string; hint: string }[] = [
  { value: "in", label: "Into Calibration Suite", hint: "Their data updates ours; nothing is written there." },
  { value: "out", label: "Out to their database", hint: "Ours updates theirs; nothing here changes." },
  { value: "both", label: "Both ways", hint: "Whichever side changed since the last run wins; both changed = the conflict rule." },
];
const DirIcon = ({ d }: { d: SyncDirection }) => (d === "in" ? <ArrowDownToLine className="w-3.5 h-3.5" /> : d === "out" ? <ArrowUpFromLine className="w-3.5 h-3.5" /> : <ArrowLeftRight className="w-3.5 h-3.5" />);


/**
 * Connections to other databases (a GAGEtrak database, a company SQL database) and the feeds that
 * move assets and calibration results between them and Calibration Suite.
 */
export function ConnectionsPage() {
  const db = useDb();
  const [selId, setSelId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ExternalConnection | "new" | null>(null);
  const conns = db.connections.filter((c) => c.active);
  const sel = conns.find((c) => c.id === selId) ?? conns[0];
  const apiOn = db.settings.apiEnabled;

  return (
    <div className="space-y-5 text-xs">
      {!isDesktop && (
        <p className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200">
          This is the browser preview: connections can be set up here, but testing them and moving data needs the desktop app.
        </p>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-[18rem_1fr] gap-5">
        <aside className="space-y-2">
          <button type="button" onClick={() => setEditing("new")} className={`${primary} w-full justify-center`}>
            <Plus className="w-3.5 h-3.5" /> New connection
          </button>
          {conns.length === 0 && <p className="p-3 text-zinc-500">No connections yet. Add one to reach a GAGEtrak database, your company's SQL server, or an Excel/CSV file.</p>}
          {conns.map((c) => {
            const feeds = db.syncFeeds.filter((f) => f.connectionId === c.id && f.active);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelId(c.id)}
                className={`w-full text-left p-3 rounded-xl border cursor-pointer ${selId !== API_ID && sel?.id === c.id ? "border-indigo-500/60 bg-indigo-500/10" : "border-zinc-800 bg-zinc-900/60 hover:border-zinc-700"}`}
              >
                <span className="flex items-center gap-2 font-semibold text-zinc-100">
                  <Database className="w-3.5 h-3.5 text-indigo-400" /> {c.name}
                </span>
                <span className="block text-zinc-500 mt-0.5">
                  {kindLabel(c.kind)}
                  {c.preset === "gagetrak" ? " · GAGEtrak" : ""} · {feeds.length} feed{feeds.length === 1 ? "" : "s"}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setSelId(API_ID)}
            className={`w-full text-left p-3 rounded-xl border cursor-pointer ${selId === API_ID ? "border-indigo-500/60 bg-indigo-500/10" : "border-zinc-800 bg-zinc-900/60 hover:border-zinc-700"}`}
          >
            <span className="flex items-center gap-2 font-semibold text-zinc-100">
              <Globe className="w-3.5 h-3.5 text-indigo-400" /> Local API
            </span>
            <span className="block text-zinc-500 mt-0.5">
              {apiOn ? "On" : "Off"} · {db.apiKeys.filter((k) => k.active).length} key{db.apiKeys.filter((k) => k.active).length === 1 ? "" : "s"}
            </span>
          </button>
        </aside>
        <section className="min-w-0">{selId === API_ID ? <LocalApiPanel /> : sel ? <ConnectionView conn={sel} onEdit={() => setEditing(sel)} /> : <EmptyHelp />}</section>
      </div>
      {editing && <ConnectionEditor conn={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={(c) => setSelId(c.id)} />}
    </div>
  );
}

function EmptyHelp() {
  return (
    <div className="p-5 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-2 text-zinc-300">
      <p className="font-semibold text-zinc-100">How it works</p>
      <p>1. Add a connection to the other database (server, database, a user it can read, and write if data goes out).</p>
      <p>2. Add a feed: pick their table of gauges (or calibration results), match their columns to ours, and pick the direction.</p>
      <p>3. Preview a run: see what would be added and changed on each side, untick anything you don't want, then apply. Every change here is in the audit trail with where it came from.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// A connection: details, test, tables, feeds
// ---------------------------------------------------------------------------------------------

function ConnectionView({ conn, onEdit }: { conn: ExternalConnection; onEdit: () => void }) {
  const db = useDb();
  const confirm = useConfirm();
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tables, setTables] = useState<sync.TableInfo[] | null>(null);
  const [sample, setSample] = useState<{ table: sync.TableInfo; rows: sync.RowsResult } | null>(null);
  const [feedEdit, setFeedEdit] = useState<SyncFeed | "new" | null>(null);
  const [preview, setPreview] = useState<sync.Preview | null>(null);
  const feeds = db.syncFeeds.filter((f) => f.connectionId === conn.id && f.active);

  useEffect(() => {
    setTest(null);
    setTables(null);
    setSample(null);
  }, [conn.id]);

  const run = async (key: string, f: () => Promise<void>) => {
    setBusy(key);
    try {
      await f();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(null);
    }
  };
  const doTest = () =>
    run("test", async () => {
      try {
        setTest({ ok: true, text: await sync.testConnection(conn, conn.id) });
      } catch (e) {
        setTest({ ok: false, text: String(e) });
      }
    });

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-3">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-zinc-100">{conn.name}</h2>
            <p className="text-zinc-400 font-mono break-all">
              {conn.kind === "sqlite" || conn.kind === "spreadsheet" ? conn.file : `${conn.user ?? ""}@${conn.host}${conn.instance ? `\\${conn.instance}` : ""}${conn.port ? `:${conn.port}` : ""}/${conn.database ?? ""}`}
            </p>
            <p className="text-zinc-500">
              {kindLabel(conn.kind)}
              {conn.encrypt ? " · encrypted" : ""}
              {conn.preset === "gagetrak" ? " · column names suggested from GAGEtrak" : ""}
            </p>
          </div>
          <button type="button" onClick={onEdit} className={secondary}>
            Edit
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void doTest()} className={secondary}>
            {busy === "test" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5" />} Test
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void run("tables", async () => setTables(await sync.listTables(conn, conn.id)))} className={secondary}>
            {busy === "tables" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Table2 className="w-3.5 h-3.5" />} Tables
          </button>
          <button
            type="button"
            onClick={async () => {
              if (!(await confirm({ title: `Remove ${conn.name}?`, message: "Its feeds stop too. Nothing in either database is deleted; the history stays in the audit trail.", confirmLabel: "Remove", danger: true }))) return;
              await withToast(api.setConnectionActive(conn.id, false), "Connection removed");
              await sync.forgetPassword(conn.id).catch(() => {});
            }}
            className={`${btn} text-rose-300 hover:bg-rose-500/10`}
          >
            Remove
          </button>
        </div>
        {test && (
          <p className={`flex items-start gap-1.5 ${test.ok ? "text-emerald-300" : "text-rose-300"}`}>
            {test.ok ? <CheckCircle2 className="w-3.5 h-3.5 mt-px shrink-0" /> : <XCircle className="w-3.5 h-3.5 mt-px shrink-0" />} {test.ok ? `Connected: ${test.text}` : test.text}
          </p>
        )}
        {tables && (
          <div className="rounded-lg border border-zinc-800 max-h-72 overflow-auto">
            {tables.length === 0 ? (
              <p className="p-3 text-zinc-500">No tables this user can see.</p>
            ) : (
              <table className="w-full">
                <tbody className="divide-y divide-zinc-800/60">
                  {tables.map((t) => (
                    <tr key={`${t.schema}.${t.name}`}>
                      <td className="px-3 py-1.5 font-mono text-zinc-200 whitespace-nowrap">
                        {t.schema ? `${t.schema}.` : ""}
                        {t.name}
                        {t.kind === "view" && <span className="ml-1.5 font-sans text-zinc-500">view</span>}
                      </td>
                      <td className="px-3 py-1.5 text-zinc-500 truncate max-w-[30rem]" title={t.columns.map((c) => c.name).join(", ")}>
                        {t.columns.map((c) => c.name).join(", ")}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <button
                          type="button"
                          className="text-indigo-300 hover:text-indigo-200 cursor-pointer"
                          onClick={() => void run("sample", async () => setSample({ table: t, rows: await sync.readRows(conn, { schema: t.schema, table: t.name }, 20) }))}
                        >
                          Look
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        {sample && <SampleRows table={sample.table} rows={sample.rows} onClose={() => setSample(null)} />}
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-zinc-100">Feeds</h3>
          <button type="button" onClick={() => setFeedEdit("new")} className={`${secondary} ml-auto`}>
            <Plus className="w-3.5 h-3.5" /> New feed
          </button>
        </div>
        {feeds.length === 0 && <p className="p-3 rounded-lg border border-zinc-800 text-zinc-500">No feeds yet. A feed says which of their tables holds the gauges (or results), how its columns match ours, and which way data goes.</p>}
        {feeds.map((f) => (
          <div key={f.id} className="p-3 rounded-xl border border-zinc-800 bg-zinc-900/60 flex flex-wrap items-center gap-3">
            <span className="text-indigo-300">
              <DirIcon d={f.direction} />
            </span>
            <div className="min-w-0 flex-1">
              <span className="block font-semibold text-zinc-100">{f.name}</span>
              <span className="block text-zinc-500">
                {ENTITY_LABELS[f.entity]} · {DIRS.find((d) => d.value === f.direction)?.label} · {f.query ? "query" : `${f.schema ? `${f.schema}.` : ""}${f.table}`} · {f.mappings.length + 1} columns
              </span>
              <span className="block text-zinc-500">{f.lastRunAt ? `Last run ${f.lastRunAt}: ${f.lastRunSummary ?? ""}` : "Never run"}</span>
            </div>
            <button type="button" onClick={() => setFeedEdit(f)} className={secondary}>
              Edit
            </button>
            <button
              type="button"
              aria-label={`Remove feed ${f.name}`}
              title="Remove the feed (nothing in either database is deleted)"
              onClick={async () => {
                if (!(await confirm({ title: `Remove the feed ${f.name}?`, message: "It stops moving data. Nothing in either database is deleted, and its history stays in the audit trail.", confirmLabel: "Remove", danger: true }))) return;
                await withToast(api.setSyncFeedActive(f.id, false), "Feed removed").catch(() => {});
              }}
              className="p-1.5 rounded text-zinc-500 hover:text-rose-300 hover:bg-zinc-800 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void run(`p-${f.id}`, async () => setPreview(await sync.previewFeed(f.id)))} className={primary}>
              {busy === `p-${f.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />} Preview a run
            </button>
          </div>
        ))}
      </div>
      {feedEdit && <FeedEditor conn={conn} feed={feedEdit === "new" ? null : feedEdit} onClose={() => setFeedEdit(null)} />}
      {preview && <PreviewModal preview={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

function SampleRows({ table, rows, onClose }: { table: sync.TableInfo; rows: sync.RowsResult; onClose: () => void }) {
  return (
    <div className="rounded-lg border border-zinc-800">
      <div className="px-3 py-2 bg-zinc-900/80 flex items-center gap-2">
        <span className="font-mono text-zinc-200">{table.name}</span>
        <span className="text-zinc-500">
          first {rows.rows.length} row{rows.rows.length === 1 ? "" : "s"}
        </span>
        <button type="button" onClick={onClose} className="ml-auto text-zinc-400 hover:text-zinc-200 cursor-pointer">
          Close
        </button>
      </div>
      <div className="overflow-auto max-h-72">
        <table className="w-max min-w-full font-mono">
          <thead className="text-zinc-500 sticky top-0 bg-zinc-950">
            <tr>
              {rows.columns.map((c) => (
                <th key={c} className="px-2 py-1 text-left font-medium whitespace-nowrap">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/60">
            {rows.rows.map((r, i) => (
              <tr key={i}>
                {rows.columns.map((c) => (
                  <td key={c} className="px-2 py-1 text-zinc-300 whitespace-nowrap">
                    {r[c] === null || r[c] === undefined ? <span className="text-zinc-600">—</span> : String(r[c])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Adding or editing a connection
// ---------------------------------------------------------------------------------------------

function ConnectionEditor({ conn, onClose, onSaved }: { conn: ExternalConnection | null; onClose: () => void; onSaved: (c: ExternalConnection) => void }) {
  const [d, setD] = useState<api.ConnectionDraft>(
    conn
      ? { name: conn.name, kind: conn.kind, preset: conn.preset, host: conn.host, port: conn.port, instance: conn.instance, database: conn.database, user: conn.user, file: conn.file, encrypt: conn.encrypt, trustCert: conn.trustCert, note: conn.note }
      : { name: "", kind: "sqlserver", preset: "gagetrak", host: "", database: "", user: "", encrypt: false, trustCert: true }
  );
  const [password, setPassword] = useState("");
  const [hasPw, setHasPw] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<api.ConnectionDraft>) => setD((x) => ({ ...x, ...p }));
  useEffect(() => {
    if (conn) void sync.hasPassword(conn.id).then(setHasPw);
  }, [conn]);
  const lite = d.kind === "sqlite";
  const sheet = d.kind === "spreadsheet";
  const browse = async () => {
    const f = await pickPath({
      directory: false,
      title: sheet ? "Pick the spreadsheet" : "Pick the database file",
      filters: sheet ? [{ name: "Spreadsheets", extensions: ["xlsx", "xlsm", "xls", "ods", "csv"] }] : [{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3"] }],
    });
    if (f) set({ file: f, name: d.name || (f.split(/[\\/]/).pop() ?? "") });
  };

  const save = async () => {
    setBusy(true);
    try {
      const saved = await withToast(api.saveConnection(d, conn?.id), conn ? "Connection saved" : "Connection added");
      if (password) {
        const where = await sync.setPassword(saved.id, password);
        if (where === "database") notify.info("There's no system keyring on this PC, so the password is kept in this app's database.");
      }
      onSaved(saved);
      onClose();
    } catch {
      // toast shows why
    } finally {
      setBusy(false);
    }
  };
  const doTest = async () => {
    setBusy(true);
    try {
      setTest({ ok: true, text: await sync.testConnection(d, conn?.id, password) });
    } catch (e) {
      setTest({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onRequestClose={onClose} size="md" labelledBy="conn-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="conn-title" className="text-sm font-semibold text-zinc-100">
          {conn ? `Edit ${conn.name}` : "New connection"}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Name" required>
            <TextInput aria-label="Connection name" value={d.name} placeholder="e.g. GAGEtrak (plant)" onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Connects to">
            <Select aria-label="Connects to" value={d.kind} onChange={(e) => set({ kind: e.target.value as ConnectionKind, port: undefined })}>
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Suggest column names from" hint="GAGEtrak: its usual field names are matched first when mapping (also for a GAGEtrak export).">
            <Select aria-label="Suggest column names from" value={d.preset} onChange={(e) => set({ preset: e.target.value as "gagetrak" | "generic" })}>
              <option value="gagetrak">GAGEtrak</option>
              <option value="generic">Any database</option>
            </Select>
          </Field>
          {lite || sheet ? (
            <Field
              label={sheet ? "Spreadsheet file" : "Database file"}
              required
              className="md:col-span-2"
              hint={
                sheet
                  ? "Each sheet is a table; its first row holds the column names (a CSV file is one table). To send data out to a new file, type a path that isn't there yet: it's created on the first write. Writing keeps every sheet's values but not formatting or formulas, so point it at a sheet kept for this."
                  : undefined
              }
            >
              <div className="flex gap-2">
                <TextInput aria-label={sheet ? "Spreadsheet file" : "Database file"} className="font-mono" value={d.file ?? ""} placeholder={sheet ? "/path/to/gages.xlsx" : "/path/to/data.db"} onChange={(e) => set({ file: e.target.value })} />
                {isDesktop && (
                  <button type="button" title="Pick a file" onClick={() => void browse()} className={secondary}>
                    <FolderOpen className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </Field>
          ) : (
            <>
              <Field label="Server" required hint="Name or IP address of the database server">
                <TextInput aria-label="Server" className="font-mono" value={d.host ?? ""} placeholder="e.g. QA-SQL01" onChange={(e) => set({ host: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Port" hint={`Default ${KINDS.find((k) => k.value === d.kind)?.port ?? ""}`}>
                  <TextInput
                    aria-label="Port"
                    inputMode="numeric"
                    className="font-mono"
                    value={d.port ?? ""}
                    onChange={(e) => set({ port: e.target.value.trim() && Number.isInteger(Number(e.target.value)) ? Number(e.target.value) : undefined })}
                  />
                </Field>
                {d.kind === "sqlserver" && (
                  <Field label="Instance" hint="e.g. SQLEXPRESS; blank for the default">
                    <TextInput aria-label="Instance" className="font-mono" value={d.instance ?? ""} onChange={(e) => set({ instance: e.target.value || undefined })} />
                  </Field>
                )}
              </div>
              <Field label="Database">
                <TextInput aria-label="Database" className="font-mono" value={d.database ?? ""} placeholder={d.preset === "gagetrak" ? "e.g. GAGEtrak" : ""} onChange={(e) => set({ database: e.target.value })} />
              </Field>
              <Field label="User" required hint={d.kind === "sqlserver" ? "A SQL Server login (Windows sign-in isn't supported yet)" : undefined}>
                <TextInput aria-label="User" className="font-mono" value={d.user ?? ""} onChange={(e) => set({ user: e.target.value })} />
              </Field>
              <Field label="Password" hint={hasPw ? "Saved in the system keyring. Type to change it." : "Kept in the system keyring, never in the data or its backups."}>
                <TextInput aria-label="Password" type="password" autoComplete="new-password" value={password} placeholder={hasPw ? "••••••••" : ""} onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <div className="space-y-2 pt-5">
                <Toggle checked={Boolean(d.encrypt)} onChange={(v) => set({ encrypt: v })} label="Encrypt the connection" />
                <Toggle checked={Boolean(d.trustCert)} onChange={(v) => set({ trustCert: v })} label="Trust the server's certificate" hint="For servers on your network with their own certificate" />
              </div>
            </>
          )}
          <Field label="Note" className="md:col-span-2">
            <TextArea rows={2} value={d.note ?? ""} onChange={(e) => set({ note: e.target.value || undefined })} />
          </Field>
        </div>
        {!sheet && (
          <p className="flex items-start gap-1.5 text-zinc-500">
          <KeyRound className="w-3.5 h-3.5 mt-px shrink-0" /> Use a login that can only read the tables you need (and write the ones data goes out to). Calibration Suite only reads and writes rows in the tables a feed names.
          </p>
        )}
        {test && <p className={test.ok ? "text-emerald-300" : "text-rose-300"}>{test.ok ? `${sheet ? "Read" : "Connected"}: ${test.text}` : test.text}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy || !isDesktop} onClick={() => void doTest()} className={`${secondary} mr-auto`}>
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plug className="w-3.5 h-3.5" />} Test
          </button>
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={() => void save()} className={primary}>
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------
// A feed: their table, the key, the column mapping, the rules
// ---------------------------------------------------------------------------------------------

function FeedEditor({ conn, feed, onClose }: { conn: ExternalConnection; feed: SyncFeed | null; onClose: () => void }) {
  const db = useDb();
  const [d, setD] = useState<api.SyncFeedDraft>(
    feed
      ? { ...feed }
      : {
          name: conn.preset === "gagetrak" ? "Gages" : "",
          connectionId: conn.id,
          entity: "assets",
          direction: "in",
          keyColumn: "",
          keyField: "id",
          mappings: [],
          addNew: true,
          addThere: false,
          conflict: "skip",
          createMissingLists: true,
          defaults: { intervalMonths: 12, calibrationProvider: "Internal" },
        }
  );
  const set = (p: Partial<api.SyncFeedDraft>) => setD((x) => ({ ...x, ...p }));
  const [tables, setTables] = useState<sync.TableInfo[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [queryCols, setQueryCols] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState(() => Object.entries(feed?.statusMap ?? {}).map(([k, v]) => `${k} = ${v}`).join("\n"));
  useEffect(() => {
    if (!isDesktop) return;
    void sync
      .listTables(conn, conn.id)
      .then(setTables)
      .catch((e) => setLoadErr(String(e)));
  }, [conn]);
  const table = tables?.find((t) => t.name === d.table && (t.schema ?? "") === (d.schema ?? ""));
  const isSheet = conn.kind === "spreadsheet";
  /** A sheet that isn't in the file yet: it's made on the first write, with our field names as its columns. */
  const newSheet = isSheet && !!d.table && !!tables && !table;
  const [typingSheet, setTypingSheet] = useState(false);
  const columns = d.query ? queryCols ?? [] : newSheet ? [...new Set([...SYNC_FIELDS[d.entity].map((f) => f.label), ...d.mappings.map((m) => m.column)])] : table?.columns.map((c) => c.name) ?? [...new Set([d.keyColumn, ...d.mappings.flatMap((m) => [m.column, m.unitColumn ?? ""])].filter(Boolean))];
  const fields = SYNC_FIELDS[d.entity];
  const mapOf = (field: string) => d.mappings.find((m) => m.field === field);
  const setMap = (field: string, patch: Partial<FieldMapping> | null) => {
    const def = fields.find((f) => f.field === field)!;
    const rest = d.mappings.filter((m) => m.field !== field);
    if (patch === null) return set({ mappings: rest });
    const cur = mapOf(field) ?? { column: "", field, transform: def.transform };
    const next = { ...cur, ...patch };
    set({ mappings: next.column ? [...rest, next].sort((a, b) => fields.findIndex((f) => f.field === a.field) - fields.findIndex((f) => f.field === b.field)) : rest });
  };
  /** Every field, with our names as their columns: for a new sheet (sending everything out). */
  const useOurNames = () => {
    const key = fields.find((f) => f.field === d.keyField);
    set({
      keyColumn: key?.label ?? d.keyColumn,
      mappings: fields.filter((f) => f.field !== d.keyField).map((f) => ({ column: f.label, field: f.field, transform: f.transform })),
    });
  };
  const suggest = () => {
    const s = suggestMappings(d.entity, columns);
    set({ mappings: s.mappings, keyColumn: s.keyColumn ?? d.keyColumn, keyField: s.keyField ?? d.keyField });
    notify.info(s.mappings.length ? `${s.mappings.length + (s.keyColumn ? 1 : 0)} columns matched by name: check them before saving.` : "No columns matched by name: pick them below.");
  };
  const loadQueryCols = async () => {
    setBusy(true);
    try {
      const r = await sync.readRows(conn, { query: d.query }, 1);
      setQueryCols(r.columns);
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    const statusMap: Record<string, string> = {};
    for (const line of statusText.split("\n")) {
      const [a, b] = line.split("=").map((x) => x?.trim());
      if (a && b) statusMap[a] = b;
    }
    setBusy(true);
    try {
      await withToast(api.saveSyncFeed({ ...d, statusMap: Object.keys(statusMap).length ? statusMap : undefined }, feed?.id), feed ? "Feed saved" : "Feed added");
      onClose();
    } catch {
      // toast
    } finally {
      setBusy(false);
    }
  };
  const types = db.taxonomy.filter((t) => t.active !== false);
  const subtypes = types.find((t) => t.id === d.defaults.typeId)?.subtypes.filter((s) => s.active !== false) ?? [];
  const keyFields = fields.filter((f) => f.canBeKey);
  const colOptions = (
    <>
      <option value="">—</option>
      {columns.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </>
  );

  return (
    <Modal open onRequestClose={onClose} size="lg" labelledBy="feed-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="feed-title" className="text-sm font-semibold text-zinc-100">
          {feed ? `Edit feed ${feed.name}` : `New feed for ${conn.name}`}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Field label="Name" required>
            <TextInput aria-label="Feed name" value={d.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Moves">
            <Select
              aria-label="Moves"
              value={d.entity}
              onChange={(e) => {
                const entity = e.target.value as SyncEntity;
                set({ entity, mappings: [], keyColumn: "", keyField: KEY_ORDER[entity][0], direction: sendsOnly(entity) ? "out" : d.direction });
              }}
            >
              <option value="assets">Assets (gauges)</option>
              <option value="records">Calibration results (out only)</option>
              <option value="people">Employees</option>
              <option value="departments">Departments</option>
              <option value="locations">Locations</option>
              <option value="events">Calendar events (shutdowns, holidays…)</option>
            </Select>
          </Field>
          <Field label="Direction" hint={DIRS.find((x) => x.value === d.direction)?.hint}>
            <Select aria-label="Direction" value={d.direction} disabled={sendsOnly(d.entity)} onChange={(e) => set({ direction: e.target.value as SyncDirection })}>
              {DIRS.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={isSheet ? "Sheet" : "Their table"}
            className="md:col-span-2"
            hint={loadErr ?? (newSheet ? "Not in the file yet: it's made on the first write, with the columns below." : tables ? undefined : isDesktop ? "Loading their tables…" : "Tables load in the desktop app")}
          >
            {typingSheet ? (
              <div className="flex gap-2">
                <TextInput
                  aria-label="New sheet name"
                  autoFocus
                  placeholder="e.g. Gages"
                  value={d.table ?? ""}
                  onChange={(e) => set({ table: e.target.value.replace(/[[\]:*?/\\]/g, "").slice(0, 31) || undefined, schema: undefined, query: undefined })}
                />
                <button type="button" onClick={() => setTypingSheet(false)} className={secondary}>
                  Done
                </button>
              </div>
            ) : (
            <Select
              aria-label="Their table"
              value={d.query ? "__query" : d.table ? `${d.schema ?? ""}|${d.table}` : ""}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "__new") {
                  set({ table: d.entity === "assets" ? "Gages" : ENTITY_LABELS[d.entity].replace(/\s.*/, ""), schema: undefined, query: undefined, direction: d.entity === "assets" ? "out" : d.direction, addThere: true });
                  setTypingSheet(true);
                } else if (v === "__query") set({ query: d.query || "SELECT * FROM ", table: undefined, schema: undefined, direction: "in" });
                else {
                  const [schema, name] = v.split("|");
                  set({ table: name || undefined, schema: schema || undefined, query: undefined });
                }
              }}
            >
              <option value="">Pick a table…</option>
              {(tables ?? []).map((t) => (
                <option key={`${t.schema}|${t.name}`} value={`${t.schema}|${t.name}`}>
                  {t.schema ? `${t.schema}.` : ""}
                  {t.name}
                  {t.kind === "view" ? " (view, read only)" : ""}
                </option>
              ))}
              {d.table && !tables?.some((t) => t.name === d.table) && <option value={`${d.schema ?? ""}|${d.table}`}>{d.table}</option>}
              {!sendsOnly(d.entity) && !isSheet && <option value="__query">A query (read only)…</option>}
              {isSheet && <option value="__new">A new sheet…</option>}
            </Select>
            )}
          </Field>
          <div className="flex items-end">
            {newSheet ? (
              <button type="button" onClick={useOurNames} className={secondary} title="Send every field, each in a column named after it">
                <Wand2 className="w-3.5 h-3.5" /> Use all our fields
              </button>
            ) : (
              <button type="button" disabled={!columns.length} onClick={suggest} className={secondary} title="Match their columns to ours by name">
                <Wand2 className="w-3.5 h-3.5" /> Suggest the columns
              </button>
            )}
          </div>
          {d.query !== undefined && (
            <Field label="Query" className="md:col-span-3" hint="One SELECT; it can only read. Join their tables here to bring in names instead of IDs.">
              <div className="flex gap-2">
                <TextArea aria-label="Query" rows={3} className="font-mono flex-1" value={d.query} onChange={(e) => set({ query: e.target.value })} />
                <button type="button" disabled={busy || !isDesktop} onClick={() => void loadQueryCols()} className={`${secondary} self-start`}>
                  <RefreshCw className="w-3.5 h-3.5" /> Columns
                </button>
              </div>
            </Field>
          )}
        </div>

        <div className="p-3 rounded-lg border border-indigo-500/30 bg-indigo-500/5 grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Their column that identifies an item" required hint={conn.preset === "gagetrak" ? "e.g. Gage ID" : undefined}>
            <Select aria-label="Their key column" value={d.keyColumn} onChange={(e) => set({ keyColumn: e.target.value, mappings: d.mappings.filter((m) => m.column !== e.target.value) })}>
              {colOptions}
            </Select>
          </Field>
          <Field label="…is the same as our" required hint={d.keyField === "id" && d.direction !== "out" ? "New assets get their ID as the asset ID" : undefined}>
            <Select aria-label="Our key field" value={d.keyField} onChange={(e) => set({ keyField: e.target.value, mappings: d.mappings.filter((m) => m.field !== e.target.value) })}>
              {keyFields.map((f) => (
                <option key={f.field} value={f.field}>
                  {f.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="rounded-lg border border-zinc-800 overflow-hidden">
          <table className="w-full">
            <thead className="bg-zinc-900/80 text-zinc-400 text-left">
              <tr>
                <th className="px-3 py-2 font-medium">Our field</th>
                <th className="px-3 py-2 font-medium">Their column</th>
                <th className="px-3 py-2 font-medium">Read as</th>
                <th className="px-3 py-2 font-medium">Goes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {fields
                .filter((f) => f.field !== d.keyField)
                .map((f) => {
                  const m = mapOf(f.field);
                  return (
                    <tr key={f.field} className={m ? "" : "opacity-70"}>
                      <td className="px-3 py-1.5 text-zinc-200">
                        {f.label}
                        {f.readOnly && !sendsOnly(d.entity) && <span className="ml-1 text-zinc-500">(sent out only)</span>}
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex gap-1.5">
                          <Select aria-label={`Their column for ${f.label}`} value={m?.column ?? ""} onChange={(e) => setMap(f.field, e.target.value ? { column: e.target.value } : null)}>
                            {colOptions}
                          </Select>
                          {m && f.transform === "interval" && (
                            <Select aria-label="Their unit column" title="Their column with Days / Weeks / Months / Years (blank = months)" value={m.unitColumn ?? ""} onChange={(e) => setMap(f.field, { unitColumn: e.target.value || undefined })}>
                              <option value="">unit: months</option>
                              {columns.map((c) => (
                                <option key={c} value={c}>
                                  unit: {c}
                                </option>
                              ))}
                            </Select>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-zinc-500">{TRANSFORM_HINT[f.transform]}</td>
                      <td className="px-3 py-1.5">
                        {m && (
                          <Select aria-label={`Direction for ${f.label}`} value={m.only ?? ""} onChange={(e) => setMap(f.field, { only: (e.target.value || undefined) as FieldMapping["only"] })}>
                            <option value="">with the feed</option>
                            <option value="in">only in</option>
                            <option value="out">only out</option>
                          </Select>
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-3">
            {d.direction !== "out" && !sendsOnly(d.entity) && (
              <Toggle checked={d.addNew} onChange={(v) => set({ addNew: v })} label={`Add their ${d.entity === "assets" ? "gauges" : ENTITY_LABELS[d.entity].toLowerCase()} we don't have`} hint="Off: rows only they have are listed but left alone." />
            )}
            {d.direction !== "in" && <Toggle checked={d.addThere} onChange={(v) => set({ addThere: v })} label="Add rows there for items they don't have" hint="Off: only rows they already have are updated." />}
            {d.direction !== "out" && (d.entity === "assets" || d.entity === "people" || d.entity === "departments") && (
              <Toggle checked={d.createMissingLists} onChange={(v) => set({ createMissingLists: v })} label="Add missing types, locations, departments and custodians" hint="Off: unknown names are left blank and listed." />
            )}
            {d.direction === "both" && (
              <Field label="When both sides changed the same field">
                <Select aria-label="Conflict rule" value={d.conflict} onChange={(e) => set({ conflict: e.target.value as SyncFeed["conflict"] })}>
                  <option value="skip">Leave it for me to decide</option>
                  <option value="theirs">Their value wins</option>
                  <option value="ours">Our value wins</option>
                </Select>
              </Field>
            )}
          </div>
          {d.direction !== "out" && d.entity === "assets" && (
            <div className="space-y-3">
              <span className="block text-zinc-400 font-medium">New assets get, when their row doesn't say</span>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Discipline">
                  <Select aria-label="Default discipline" value={d.defaults.typeId ?? ""} onChange={(e) => set({ defaults: { ...d.defaults, typeId: e.target.value || undefined, subtypeId: undefined } })}>
                    <option value="">—</option>
                    {types.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Sub-discipline">
                  <Select aria-label="Default sub-discipline" value={d.defaults.subtypeId ?? ""} onChange={(e) => set({ defaults: { ...d.defaults, subtypeId: e.target.value || undefined } })}>
                    <option value="">—</option>
                    {subtypes.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Interval (months)">
                  <TextInput aria-label="Default interval" inputMode="numeric" value={d.defaults.intervalMonths ?? ""} onChange={(e) => set({ defaults: { ...d.defaults, intervalMonths: Number(e.target.value) || undefined } })} />
                </Field>
                <Field label="Calibrated">
                  <Select aria-label="Default provider" value={d.defaults.calibrationProvider ?? "Internal"} onChange={(e) => set({ defaults: { ...d.defaults, calibrationProvider: e.target.value as "Internal" | "External" } })}>
                    <option value="Internal">In house</option>
                    <option value="External">Outside</option>
                  </Select>
                </Field>
              </div>
              {mapOf("lifecycle") && (
                <Field label="Their status words" hint="One per line, e.g. OUT FOR CAL = Active. Common words (Active, Lost, Retired, Scrapped, Spare…) are understood already.">
                  <TextArea aria-label="Status words" rows={3} className="font-mono" value={statusText} onChange={(e) => setStatusText(e.target.value)} />
                </Field>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={() => void save()} className={primary}>
            Save the feed
          </button>
        </div>
      </div>
    </Modal>
  );
}

const TRANSFORM_HINT: Record<string, string> = {
  text: "text",
  number: "number",
  date: "date (any format)",
  money: "dollars",
  interval: "number + unit → months",
  lookup: "name, matched to our list",
  status: "status word",
  bool: "yes / no",
};

// ---------------------------------------------------------------------------------------------
// Previewing a run and applying it
// ---------------------------------------------------------------------------------------------

const KIND_LABEL: Record<PlanKind, string> = {
  "add-here": "Add here",
  "add-there": "Add there",
  update: "Update",
  conflict: "Conflict",
  same: "Same",
  "only-there": "Only there",
  "only-here": "Only here",
};
const KIND_TONE: Record<PlanKind, string> = {
  "add-here": "text-emerald-300 border-emerald-500/40 bg-emerald-500/10",
  "add-there": "text-sky-300 border-sky-500/40 bg-sky-500/10",
  update: "text-indigo-200 border-indigo-500/40 bg-indigo-500/10",
  conflict: "text-amber-200 border-amber-500/40 bg-amber-500/10",
  same: "text-zinc-400 border-zinc-700 bg-zinc-800/40",
  "only-there": "text-zinc-400 border-zinc-700 bg-zinc-800/40",
  "only-here": "text-zinc-400 border-zinc-700 bg-zinc-800/40",
};
const ACTIONABLE: PlanKind[] = ["add-here", "add-there", "update", "conflict"];

function PreviewModal({ preview, onClose }: { preview: sync.Preview; onClose: () => void }) {
  const { plan, feed } = preview;
  const [filter, setFilter] = useState<PlanKind | "todo">("todo");
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(plan.items.filter((i) => ACTIONABLE.includes(i.kind) && i.changes.some((c) => c.winner)).map((i) => i.key)));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<sync.RunResult | null>(null);
  // Conflicts decided here: "key|field" → which side wins.
  const [picks, setPicks] = useState<Map<string, "ours" | "theirs">>(new Map());
  const pick = (key: string, field: string, w: "ours" | "theirs") => {
    setPicks((cur) => new Map(cur).set(`${key}|${field}`, w));
    setChosen((cur) => new Set(cur).add(key));
  };
  const withPicks = (item: PlanItem): PlanItem => {
    if (item.kind !== "conflict") return item;
    const changes = item.changes.map((c) => (c.winner ? c : { ...c, winner: picks.get(`${item.key}|${c.field}`) }));
    return { ...item, changes, kind: changes.every((c) => c.winner) ? "update" : "conflict" };
  };
  const shown = useMemo(() => plan.items.filter((i) => (filter === "todo" ? ACTIONABLE.includes(i.kind) : i.kind === filter)).slice(0, 500), [plan, filter]);
  const toggle = (k: string) => setChosen((cur) => {
    const n = new Set(cur);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    return n;
  });
  const apply = async () => {
    setBusy(true);
    try {
      const r = await sync.applyPreview({ ...preview, plan: { ...plan, items: plan.items.map(withPicks) } }, chosen);
      setResult(r);
      notify.success(r.summary);
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  };
  const todo = plan.items.filter((i) => ACTIONABLE.includes(i.kind)).length;

  return (
    <Modal open onRequestClose={onClose} size="full" labelledBy="preview-title">
      <div className="p-5 space-y-3 text-xs flex flex-col max-h-[90vh]">
        <div>
          <h2 id="preview-title" className="text-sm font-semibold text-zinc-100">
            Preview: {feed.name}
          </h2>
          <p className="text-zinc-400">
            {preview.theirCount} rows read from their side{preview.truncated ? " (more were there: only the first ones were read)" : ""}
            {plan.noKey ? ` · ${plan.noKey} without a key, left out` : ""}
            {plan.duplicateKeys.length ? ` · key used twice: ${plan.duplicateKeys.slice(0, 5).join(", ")}${plan.duplicateKeys.length > 5 ? "…" : ""}` : ""}. Nothing has changed yet.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => setFilter("todo")} className={`px-2.5 py-1 rounded-md border cursor-pointer ${filter === "todo" ? "border-indigo-500 text-indigo-200" : "border-zinc-700 text-zinc-400"}`}>
            To do · {todo}
          </button>
          {(Object.keys(KIND_LABEL) as PlanKind[]).map((k) =>
            plan.counts[k] ? (
              <button key={k} type="button" onClick={() => setFilter(k)} className={`px-2.5 py-1 rounded-md border cursor-pointer ${filter === k ? "ring-1 ring-indigo-400" : ""} ${KIND_TONE[k]}`}>
                {KIND_LABEL[k]} · {plan.counts[k]}
              </button>
            ) : null
          )}
          {filter === "todo" && todo > 0 && (
            <span className="ml-auto flex gap-2">
              <button type="button" className="text-indigo-300 cursor-pointer" onClick={() => setChosen(new Set(plan.items.filter((i) => ACTIONABLE.includes(i.kind)).map((i) => i.key)))}>
                Tick all
              </button>
              <button type="button" className="text-indigo-300 cursor-pointer" onClick={() => setChosen(new Set())}>
                Untick all
              </button>
            </span>
          )}
        </div>
        <div className="flex-1 overflow-auto rounded-lg border border-zinc-800 min-h-[12rem]">
          {shown.length === 0 ? (
            <p className="p-4 text-zinc-500">{filter === "todo" ? "Nothing to do: both sides match." : "None."}</p>
          ) : (
            <table className="w-full">
              <tbody className="divide-y divide-zinc-800/60">
                {shown.map((i) => (
                  <PreviewRow
                    key={i.key}
                    entity={feed.entity}
                    item={withPicks(i)}
                    conflicted={i.kind === "conflict"}
                    onPick={(field, w) => pick(i.key, field, w)}
                    checked={chosen.has(i.key)}
                    onToggle={ACTIONABLE.includes(i.kind) ? () => toggle(i.key) : undefined}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
        {result && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 space-y-1">
            <p>Done: {result.summary}.{result.written?.skipped ? ` ${result.written.skipped} row(s) there were skipped (no key, or adding rows there is off).` : ""}</p>
            {result.warnings.length > 0 && <p className="text-amber-200">Left blank: {result.warnings.slice(0, 8).join("; ")}{result.warnings.length > 8 ? "…" : ""}</p>}
          </div>
        )}
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-zinc-500">For a conflict, click the value to keep; one left with "?" isn't changed on either side.</span>
          <button type="button" onClick={onClose} className={quiet}>
            {result ? "Close" : "Cancel"}
          </button>
          {!result && (
            <button type="button" disabled={busy || !chosen.size} onClick={() => void apply()} className={primary}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Apply {chosen.size} item{chosen.size === 1 ? "" : "s"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function PreviewRow({
  entity,
  item,
  conflicted,
  onPick,
  checked,
  onToggle,
}: {
  entity: Entity;
  item: PlanItem;
  conflicted: boolean;
  onPick: (field: string, w: "ours" | "theirs") => void;
  checked: boolean;
  onToggle?: () => void;
}) {
  const side = (c: PlanItem["changes"][number], which: "ours" | "theirs") => {
    const v = show(entity, c.field, which === "ours" ? c.ours : c.theirs);
    const won = c.winner === which;
    const tone = won ? (which === "ours" ? "text-sky-200" : "text-emerald-200") : c.winner ? "text-zinc-500 line-through decoration-zinc-600" : "text-zinc-300";
    // In a conflict, each side is a button that picks it.
    if (!conflicted) return <span className={tone}>{v}</span>;
    return (
      <button
        type="button"
        title={which === "ours" ? "Keep ours (and write it there)" : "Use theirs here"}
        onClick={() => onPick(c.field, which)}
        className={`px-1 rounded border cursor-pointer ${won ? "border-current" : "border-dashed border-zinc-600 hover:border-zinc-400"} ${tone}`}
      >
        {v}
      </button>
    );
  };
  return (
    <tr className="align-top">
      <td className="px-3 py-2 w-8">{onToggle && <input type="checkbox" aria-label={`Apply ${item.key}`} checked={checked} onChange={onToggle} className="accent-indigo-500" />}</td>
      <td className="px-3 py-2 font-mono text-zinc-100 whitespace-nowrap">
        {item.key}
        {item.ourId && item.ourId !== item.key && <span className="block font-sans text-zinc-500">ours: {item.ourId}</span>}
      </td>
      <td className="px-3 py-2 w-24">
        <span className={`inline-block px-2 py-0.5 rounded-md border ${KIND_TONE[conflicted ? "conflict" : item.kind]}`}>{KIND_LABEL[conflicted ? "conflict" : item.kind]}</span>
      </td>
      <td className="px-3 py-2 text-zinc-300">
        {item.note && <span className="block text-zinc-500">{item.note}</span>}
        {conflicted && <span className="block text-zinc-500 mb-0.5">Ours (left) and theirs (right) differ: click the one to keep.</span>}
        {item.changes.map((c) => (
          <span key={c.field} className="block py-px">
            <span className="text-zinc-400">{c.label}: </span>
            {item.kind === "add-here" ? (
              <span className="text-emerald-200">{show(entity, c.field, c.theirs)}</span>
            ) : item.kind === "add-there" ? (
              <span className="text-sky-200">{show(entity, c.field, c.ours)}</span>
            ) : (
              <>
                {side(c, "ours")}
                <span className="mx-1.5 text-zinc-500">{c.winner === "theirs" ? "←" : c.winner === "ours" ? "→" : "?"}</span>
                {side(c, "theirs")}
              </>
            )}
          </span>
        ))}
      </td>
    </tr>
  );
}
