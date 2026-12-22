import { primary, secondary, quiet } from "./ui/buttons";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Database, Loader2, Server, Share2 } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { getSaveStatus, isDesktop, subscribeSaveStatus } from "../data/persist";
import { Field, TextInput, Toggle } from "./ui/Field";
import { Modal } from "./ui/Modal";
import { useConfirm } from "./ui/Confirm";
import { notify } from "../utils/notify";

interface ServerConfig {
  host: string;
  port?: number;
  database: string;
  user: string;
  ssl: boolean;
}
interface StorageInfo {
  mode: "local" | "server";
  server?: ServerConfig | null;
  hasPassword: boolean;
  localPath: string;
  problem?: string | null;
}
interface Probe {
  server: string;
  hasData: boolean;
  records: number;
  canCreate: boolean;
}


/**
 * Settings → Data and backups → Where the data lives: this PC's own file, or a shared PostgreSQL
 * server for several PCs. This is a setting of this PC; switching restarts the app.
 */
export function StoragePanel() {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [editing, setEditing] = useState(false);
  const confirm = useConfirm();
  const status = useSyncExternalStore(subscribeSaveStatus, getSaveStatus, getSaveStatus);
  useEffect(() => {
    if (isDesktop) void invoke<StorageInfo>("storage_info").then(setInfo);
  }, []);
  if (!isDesktop || !info) return null;
  const onServer = info.mode === "server";

  const useLocal = async () => {
    if (
      !(await confirm({
        title: "Go back to this PC's own data?",
        message: "The app restarts and works on the database file on this PC, as it was before this PC joined the server. The server's data stays on the server for the other PCs.",
        confirmLabel: "Use this PC's data",
      }))
    )
      return;
    await invoke("storage_use_local").catch((e) => notify.error(e));
  };

  return (
    <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/30 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {onServer ? <Share2 className="w-4 h-4 text-indigo-400" /> : <Database className="w-4 h-4 text-indigo-400" />}
        <h4 className="text-sm font-semibold text-zinc-200">Where the data lives</h4>
        <span className="text-zinc-400">
          {onServer ? `Shared server: ${info.server?.user}@${info.server?.host}:${info.server?.port ?? 5432}/${info.server?.database}` : "This PC only"}
        </span>
        {onServer && (
          <span className={status.offline ? "text-rose-300" : "text-emerald-300"}>
            {status.offline ? "Can't reach the server" : status.lastSyncAt ? `Up to date ${new Date(status.lastSyncAt).toLocaleTimeString()}` : "Connected"}
          </span>
        )}
        <span className="flex-1" />
        {onServer ? (
          <>
            <button type="button" onClick={() => setEditing(true)} className={secondary}>
              Change server
            </button>
            <button type="button" onClick={() => void useLocal()} className={secondary}>
              Use this PC's data
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setEditing(true)} className={primary}>
            <Server className="w-3.5 h-3.5" /> Share with other PCs…
          </button>
        )}
      </div>
      <p className="text-zinc-500">
        {onServer
          ? "Every PC set to this server works on the same assets, records and users. Each one picks up the others' changes within a few seconds; if two people change the same thing at once, the second is told and gets the newer copy."
          : `Everything is in one file on this PC (${info.localPath}). To let several PCs work on the same data, put it on a PostgreSQL server your IT department runs (or any PC on the network with PostgreSQL installed).`}
      </p>
      {editing && <ServerModal current={info} onClose={() => setEditing(false)} />}
    </div>
  );
}

function ServerModal({ current, onClose }: { current: StorageInfo; onClose: () => void }) {
  const [cfg, setCfg] = useState<ServerConfig>(current.server ?? { host: "", database: "calibration_suite", user: "", ssl: false });
  const [password, setPassword] = useState("");
  const [probe, setProbe] = useState<Probe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copyLocal, setCopyLocal] = useState(current.mode === "local");
  const [replace, setReplace] = useState(false);
  const set = (p: Partial<ServerConfig>) => {
    setCfg((c) => ({ ...c, ...p }));
    setProbe(null);
  };
  const test = async () => {
    setBusy("test");
    setError(null);
    try {
      const p = await invoke<Probe>("storage_test", { server: cfg, password: password || null });
      setProbe(p);
      if (p.hasData) setCopyLocal(false);
    } catch (e) {
      setError(String(e));
      setProbe(null);
    } finally {
      setBusy(null);
    }
  };
  const go = async () => {
    setBusy("go");
    setError(null);
    try {
      // The app restarts when this works.
      await invoke("storage_use_server", { server: cfg, password: password || null, copyLocal, replace });
    } catch (e) {
      setError(String(e));
      setBusy(null);
    }
  };
  const ready = !!probe && (!copyLocal || !probe.hasData || replace) && (probe.hasData || probe.canCreate);
  return (
    <Modal open onRequestClose={onClose} size="md" labelledBy="srv-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="srv-title" className="text-sm font-semibold text-zinc-100">
          Shared database server (PostgreSQL)
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Server" required hint="Name or IP address">
            <TextInput aria-label="Shared server" className="font-mono" value={cfg.host} placeholder="e.g. qa-db01" onChange={(e) => set({ host: e.target.value })} />
          </Field>
          <Field label="Port" hint="Default 5432">
            <TextInput
              aria-label="Shared server port"
              inputMode="numeric"
              className="font-mono"
              value={cfg.port ?? ""}
              onChange={(e) => set({ port: e.target.value.trim() && Number.isInteger(Number(e.target.value)) ? Number(e.target.value) : undefined })}
            />
          </Field>
          <Field label="Database" required hint="An empty database made for this app is simplest.">
            <TextInput aria-label="Shared database name" className="font-mono" value={cfg.database} onChange={(e) => set({ database: e.target.value })} />
          </Field>
          <Field label="User" required>
            <TextInput aria-label="Shared database user" className="font-mono" value={cfg.user} onChange={(e) => set({ user: e.target.value })} />
          </Field>
          <Field label="Password" hint={current.hasPassword ? "Saved. Type to change it." : "Kept in this PC's keyring."}>
            <TextInput aria-label="Shared database password" type="password" autoComplete="new-password" value={password} placeholder={current.hasPassword ? "••••••••" : ""} onChange={(e) => { setPassword(e.target.value); setProbe(null); }} />
          </Field>
          <div className="pt-5">
            <Toggle checked={cfg.ssl} onChange={(v) => set({ ssl: v })} label="Require an encrypted connection" />
          </div>
        </div>
        <button type="button" disabled={!!busy || !cfg.host || !cfg.database || !cfg.user} onClick={() => void test()} className={secondary}>
          {busy === "test" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Server className="w-3.5 h-3.5" />} Test the server
        </button>
        {error && <p className="text-rose-300">{error}</p>}
        {probe && (
          <div className="p-3 rounded-lg border border-zinc-800 space-y-2">
            <p className="text-emerald-300">Connected: {probe.server}</p>
            {probe.hasData ? (
              <p className="text-zinc-300">It already holds Calibration Suite data ({probe.records} records): this PC will work on that.</p>
            ) : (
              <p className="text-zinc-300">It's empty. {probe.canCreate ? "The app sets up its tables there." : "This login can't make tables there: ask for one that can, or have the tables made."}</p>
            )}
            {current.mode === "local" && (
              <Toggle
                checked={copyLocal}
                onChange={setCopyLocal}
                label="Copy this PC's data up to the server"
                hint={probe.hasData ? "The server's data would be replaced by this PC's." : "For the first PC: the others then connect without copying."}
              />
            )}
            {copyLocal && probe.hasData && <Toggle checked={replace} onChange={setReplace} label={`Yes, replace the ${probe.records} records on the server`} />}
          </div>
        )}
        <p className="text-zinc-500">
          Backups still work: a backup taken on any PC is a full copy of the shared data, as a file that restores on any PC. This PC's own data file is kept as it is, to go back to.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={!!busy || !ready} onClick={() => void go()} className={primary}>
            {busy === "go" && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Switch and restart
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** For the start-up error screen: the shared server is down. */
export function ServerDownActions() {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex gap-2 pt-2">
      <button type="button" disabled={busy} onClick={() => { setBusy(true); void invoke("app_restart"); }} className={primary}>
        Try again
      </button>
      <button type="button" disabled={busy} onClick={() => { setBusy(true); void invoke("storage_use_local"); }} className={secondary}>
        Work on this PC's own data instead
      </button>
    </div>
  );
}
