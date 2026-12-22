/**
 * Uploaded files, held by attachment ID.
 *
 * In the desktop app each upload is stored in the database (so backups include it) and fetched
 * back the first time it's shown; in a plain browser the bytes live in memory for the session.
 * Nothing is ever written anywhere else on the PC.
 */
import { useEffect, useSyncExternalStore } from "react";
import { isDesktop, loadFile, storeFile } from "./persist";

const blobs = new Map<string, Blob>();
const urls = new Map<string, string>();
const loading = new Map<string, Promise<Blob | undefined>>();
const missing = new Set<string>();
let tick = 0;
const listeners = new Set<() => void>();
const changed = () => {
  tick++;
  listeners.forEach((l) => l());
};

export function putFile(attachmentId: string, file: Blob, name = "file"): void {
  blobs.set(attachmentId, file);
  missing.delete(attachmentId);
  const old = urls.get(attachmentId);
  if (old) URL.revokeObjectURL(old);
  urls.delete(attachmentId);
  changed();
  const fileName = (file as File).name || name;
  storeFile(attachmentId, file, fileName).catch((e) => console.error(`File ${attachmentId} wasn't saved`, e));
}

/** Fetches a stored file from the database (once), then tells the screens. */
export function fetchFile(attachmentId: string): Promise<Blob | undefined> {
  const have = blobs.get(attachmentId);
  if (have) return Promise.resolve(have);
  if (!isDesktop || missing.has(attachmentId)) return Promise.resolve(undefined);
  let p = loading.get(attachmentId);
  if (!p) {
    p = loadFile(attachmentId).then((buf) => {
      loading.delete(attachmentId);
      if (!buf) {
        missing.add(attachmentId);
        return undefined;
      }
      const b = new Blob([buf]);
      blobs.set(attachmentId, b);
      changed();
      return b;
    });
    loading.set(attachmentId, p);
  }
  return p;
}


/** A URL that opens the file, or undefined when its bytes aren't loaded (yet). */
export function fileUrl(attachmentId: string | undefined): string | undefined {
  if (!attachmentId) return undefined;
  const blob = blobs.get(attachmentId);
  if (!blob) {
    void fetchFile(attachmentId);
    return undefined;
  }
  let url = urls.get(attachmentId);
  if (!url) {
    url = URL.createObjectURL(blob);
    urls.set(attachmentId, url);
  }
  return url;
}

/** fileUrl for a screen: re-renders when the file arrives from the database. */
export function useFileUrl(attachmentId: string | undefined): string | undefined {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => tick
  );
  useEffect(() => {
    if (attachmentId) void fetchFile(attachmentId);
  }, [attachmentId]);
  return fileUrl(attachmentId);
}

/** "1.2 MB", "340 KB". */
export function formatFileSize(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The file's bytes as a data URL (for putting an image into a PDF), or undefined. */
export async function fileDataUrl(attachmentId: string | undefined): Promise<string | undefined> {
  const blob = attachmentId ? await fetchFile(attachmentId) : undefined;
  if (!blob) return undefined;
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : undefined);
    r.onerror = () => resolve(undefined);
    r.readAsDataURL(blob);
  });
}
