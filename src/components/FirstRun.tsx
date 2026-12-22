import { useState } from "react";
import { Database, FlaskConical, Loader2, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ServerDownActions } from "./StoragePanel";

/** The window has no system title bar: a strip to drag it by, and a close button. */
export function TitleStrip() {
  return (
    <div data-tauri-drag-region className="fixed top-0 inset-x-0 h-10 flex items-center justify-end px-2 z-10">
      <button type="button" aria-label="Close" onClick={() => void getCurrentWindow().close().catch(() => {})} className="p-2 rounded-lg text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}

/**
 * Shown once, on a new install: the database is empty, so pick how to start. Nothing else in the
 * app opens until one is chosen.
 */
export function FirstRun({ dbPath, onChoose }: { dbPath?: string; onChoose: (withExamples: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState<null | boolean>(null);
  const [error, setError] = useState<string | null>(null);
  const choose = async (examples: boolean) => {
    setBusy(examples);
    setError(null);
    try {
      await onChoose(examples);
    } catch (e) {
      setError(String(e));
      setBusy(null);
    }
  };
  const card = "flex-1 text-left p-5 rounded-xl border border-zinc-800 bg-zinc-900/60 hover:border-indigo-500/60 hover:bg-zinc-900 disabled:opacity-50 cursor-pointer space-y-2";
  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-950 text-zinc-100 p-8 text-sm">
      <TitleStrip />
      <div className="max-w-2xl w-full space-y-6">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Welcome to Calibration Suite</h1>
          <p className="text-zinc-400">This is a new database. How would you like to start? You can't switch later without restoring a backup, so pick the empty one for real work.</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-4">
          <button type="button" disabled={busy !== null} onClick={() => void choose(false)} className={card}>
            <span className="flex items-center gap-2 font-semibold">
              {busy === false ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4 text-indigo-400" />} Start empty
            </span>
            <span className="block text-zinc-400">An administrator user, the standard disciplines and default settings. Add your own assets, standards and sheets.</span>
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void choose(true)} className={card}>
            <span className="flex items-center gap-2 font-semibold">
              {busy === true ? <Loader2 className="w-4 h-4 animate-spin" /> : <FlaskConical className="w-4 h-4 text-amber-400" />} Start with the example data
            </span>
            <span className="block text-zinc-400">A made-up lab with gauges, standards, sheets, uncertainty budgets and records, to try things out.</span>
          </button>
        </div>
        {error && <p className="text-rose-300">Couldn't set up the database: {error}</p>}
        {dbPath && <p className="text-xs text-zinc-500 font-mono break-all">Database: {dbPath}</p>}
      </div>
    </div>
  );
}

/** Shown when the database can't be opened at all. */
export function DatabaseError({ message }: { message: string }) {
  const serverDown = /shared database/i.test(message);
  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-950 text-zinc-100 p-8 text-sm">
      <TitleStrip />
      <div className="max-w-xl space-y-2">
        <h1 className="text-lg font-semibold text-rose-300">{serverDown ? "The shared database can't be reached" : "The database couldn't be opened"}</h1>
        <p className="text-zinc-300">{message}</p>
        {serverDown ? (
          <>
            <p className="text-zinc-500">Check the network and that the server is running, then try again. Working on this PC's own data instead switches this PC back to its own file (its changes won't reach the others).</p>
            <ServerDownActions />
          </>
        ) : (
          <p className="text-zinc-500">Nothing was changed. Close the app and try again; if it keeps happening, restore the latest backup from the backups folder.</p>
        )}
      </div>
    </div>
  );
}
