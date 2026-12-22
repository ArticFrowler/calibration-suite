import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Archive, Database, FolderOpen, History, Loader2, RotateCcw, Save } from "lucide-react";
import { useConfirm } from "./ui/Confirm";
import { formatFileSize } from "../data/files";
import { backupNow, BackupEntry, dbInfo, DbInfo, getSaveStatus, isDesktop, listBackups, pickPath, restoreBackup, subscribeSaveStatus } from "../data/persist";
import { notify, withToast } from "../utils/notify";

const REASON: Record<BackupEntry["reason"], string> = { auto: "Automatic", manual: "Manual", "before-restore": "Before a restore" };

/**
 * The database and its backups: where the data lives, how big it is, backing up now, and
 * restoring a backup (a safety copy of the current data is always taken first).
 */
export function DataBackupsPanel({ folderSetting }: { folderSetting: string }) {
  const confirm = useConfirm();
  const status = useSyncExternalStore(subscribeSaveStatus, getSaveStatus);
  const [info, setInfo] = useState<DbInfo | null>(null);
  const [backups, setBackups] = useState<BackupEntry[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isDesktop) return;
    try {
      const [i, b] = await Promise.all([dbInfo(), listBackups()]);
      setInfo(i);
      setBackups(b);
      setLoadError(null);
    } catch (e) {
      setLoadError(String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh, folderSetting]);

  if (!isDesktop)
    return (
      <p className="p-3 rounded-lg bg-zinc-950/60 border border-zinc-800 text-zinc-400">
        This is the browser preview: the data is the example set, kept in memory, and nothing is saved. In the desktop app it lives in a database on this PC, with backups.
      </p>
    );

  const run = async (key: string, f: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await f();
    } catch {
      // toast shows why
    } finally {
      setBusy(null);
      void refresh();
    }
  };
  const restore = async (path: string, label: string) => {
    const ok = await confirm({
      title: "Restore this backup?",
      message: `Everything in the app goes back to ${label}. Changes made since then are replaced. A copy of the data as it is now is saved first ("Before a restore"), so this can be undone.`,
      confirmLabel: "Restore",
      danger: true,
    });
    if (!ok) return;
    await run("restore", () => withToast(restoreBackup(path), "Backup restored; the data was reloaded"));
  };
  const restoreFromFile = async () => {
    const path = await pickPath({ directory: false, title: "Pick a Calibration Suite backup", filters: [{ name: "Backups", extensions: ["db"] }] });
    if (path) await restore(path, "the picked backup");
  };

  const counts = info?.counts ?? {};
  const main = [
    ["assets", "assets"],
    ["records", "calibrations"],
    ["templates", "sheets"],
    ["auditLog", "audit entries"],
  ] as const;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="p-3 rounded-lg bg-zinc-950/60 border border-zinc-800 space-y-1.5">
          <span className="flex items-center gap-1.5 font-semibold text-zinc-200">
            <Database className="w-3.5 h-3.5 text-indigo-400" /> Database
          </span>
          <span className="block font-mono text-zinc-400 break-all">{info?.path ?? status.dbPath ?? "—"}</span>
          {info && (
            <span className="block text-zinc-400">
              {formatFileSize(info.sizeBytes)} · {main.map(([k, l]) => `${counts[k] ?? 0} ${l}`).join(" · ")} · {info.files} file{info.files === 1 ? "" : "s"} ({formatFileSize(info.fileBytes)})
            </span>
          )}
          <span className={`block ${status.error ? "text-rose-300" : "text-zinc-500"}`}>
            {status.busy ? "Saving…" : status.error ? `Last save failed: ${status.error}` : status.lastSavedAt ? `All changes saved (${new Date(status.lastSavedAt).toLocaleTimeString()})` : "All changes saved"}
          </span>
        </div>
        <div className="p-3 rounded-lg bg-zinc-950/60 border border-zinc-800 space-y-1.5">
          <span className="flex items-center gap-1.5 font-semibold text-zinc-200">
            <Archive className="w-3.5 h-3.5 text-indigo-400" /> Backups
          </span>
          <span className="block font-mono text-zinc-400 break-all">{folderSetting.trim() || status.defaultBackupFolder || "—"}</span>
          <span className="block text-zinc-400">Last backup: {info?.lastBackupAt ?? "never"}</span>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" disabled={busy !== null} onClick={() => void run("now", () => withToast(backupNow("manual"), "Backup taken"))} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 cursor-pointer">
              {busy === "now" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Back up now
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void restoreFromFile()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-50 cursor-pointer">
              <FolderOpen className="w-3.5 h-3.5" /> Restore from a file…
            </button>
          </div>
        </div>
      </div>
      {loadError && <p className="text-rose-300">{loadError}</p>}
      <div className="rounded-lg border border-zinc-800 overflow-hidden">
        <div className="px-3 py-2 bg-zinc-900/80 flex items-center gap-1.5 text-zinc-300 font-medium">
          <History className="w-3.5 h-3.5" /> Backups in the folder {backups ? `(${backups.length})` : ""}
        </div>
        {backups === null ? (
          <p className="px-3 py-4 text-zinc-500">Loading…</p>
        ) : backups.length === 0 ? (
          <p className="px-3 py-4 text-zinc-500">No backups yet.</p>
        ) : (
          <table className="w-full">
            <tbody className="divide-y divide-zinc-800/60">
              {backups.slice(0, 50).map((b) => (
                <tr key={b.path}>
                  <td className="px-3 py-1.5 font-mono text-zinc-200 whitespace-nowrap">{b.takenAt}</td>
                  <td className="px-3 py-1.5 text-zinc-400">{REASON[b.reason] ?? b.reason}</td>
                  <td className="px-3 py-1.5 text-right font-mono text-zinc-400">{formatFileSize(b.sizeBytes)}</td>
                  <td className="px-3 py-1.5 text-right">
                    <button type="button" disabled={busy !== null} onClick={() => void restore(b.path, `the backup from ${b.takenAt}`)} className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 disabled:opacity-50 cursor-pointer">
                      {busy === "restore" ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />} Restore
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/** Picks a folder for backups (desktop only). */
export async function pickBackupFolder(): Promise<string | null> {
  try {
    return await pickPath({ directory: true, title: "Folder for backups" });
  } catch (e) {
    notify.error(e);
    return null;
  }
}
