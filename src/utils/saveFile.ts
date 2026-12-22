/**
 * Saving anything to a file (exports, certificates, reports): in the desktop app the user picks
 * the folder and file name in a Save dialog; in the browser preview it's a normal download.
 */
import { invoke } from "@tauri-apps/api/core";
import { notify } from "./notify";

const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const LAST_DIR = "calibration-suite.lastSaveFolder";

const FILTERS: Record<string, { name: string; extensions: string[] }> = {
  csv: { name: "CSV (Excel)", extensions: ["csv"] },
  pdf: { name: "PDF", extensions: ["pdf"] },
  txt: { name: "Text", extensions: ["txt"] },
  eml: { name: "Email", extensions: ["eml"] },
  png: { name: "Image", extensions: ["png"] },
};

/** Asks where to save, then writes it. Returns where it went, or null when cancelled. */
export async function saveAs(defaultName: string, data: Blob | string, mime = "application/octet-stream"): Promise<string | null> {
  const blob = typeof data === "string" ? new Blob([data], { type: mime }) : data;
  if (!isDesktop) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = defaultName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return defaultName;
  }
  const ext = defaultName.split(".").pop()?.toLowerCase() ?? "";
  let lastDir = "";
  try {
    lastDir = localStorage.getItem(LAST_DIR) ?? "";
  } catch {
    /* none */
  }
  const sep = lastDir.includes("\\") ? "\\" : "/";
  const path = await invoke<string | null>("plugin:dialog|save", {
    options: { title: "Save as", defaultPath: lastDir ? `${lastDir}${sep}${defaultName}` : defaultName, filters: FILTERS[ext] ? [FILTERS[ext]] : undefined },
  });
  if (!path) return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  await invoke("file_save", bytes, { headers: { "x-path": encodeURIComponent(path) } });
  try {
    localStorage.setItem(LAST_DIR, path.replace(/[\\/][^\\/]*$/, ""));
  } catch {
    /* fine */
  }
  notify.success(`Saved ${path.split(/[\\/]/).pop()}`);
  return path;
}
