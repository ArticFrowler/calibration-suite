import { useEffect, useState, useSyncExternalStore } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { getSaveStatus, isDesktop, subscribeSaveStatus } from "../data/persist";

/** Settings → About: version, license, and where the data is. */
export function AboutPanel() {
  const [version, setVersion] = useState<string | null>(null);
  const status = useSyncExternalStore(subscribeSaveStatus, getSaveStatus, getSaveStatus);
  useEffect(() => {
    if (isDesktop) void getVersion().then(setVersion).catch(() => {});
  }, []);
  return (
    <div className="grid grid-cols-1 md:grid-cols-[10rem_1fr] gap-x-4 gap-y-2">
      <span className="text-zinc-500">Version</span>
      <span className="text-zinc-100 font-mono">{version ?? (isDesktop ? "…" : "browser preview")}</span>
      <span className="text-zinc-500">License</span>
      <span className="text-zinc-300">MIT: free to use, change and share, with no warranty. See the LICENSE file that came with the app.</span>
      <span className="text-zinc-500">Your data</span>
      <span className="text-zinc-300">
        {status.shared ? `On the shared server ${status.dbPath ?? ""}.` : status.dbPath ? `In ${status.dbPath} on this PC.` : "In this browser only (preview)."} The app never sends data anywhere you
        haven't set up yourself (a connection, a shared server or the local API).
      </span>
      <span className="text-zinc-500">Built with</span>
      <span className="text-zinc-300">Tauri, Rust, SQLite, React and TypeScript, and the open-source libraries listed in package.json and Cargo.toml, each under its own license.</span>
    </div>
  );
}
