import { saveAs } from "./saveFile";
import { notify } from "./notify";
/**
 * CSV helpers for import and export (G4). Handles quoted fields, commas and line breaks
 * inside quotes, doubled quotes, and \r\n or \n line endings.
 */

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  // Drop a UTF-8 byte-order mark that Excel adds.
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Skip completely empty lines.
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

function escapeCell(value: unknown): string {
  const s = value === undefined || value === null ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(escapeCell).join(",")).join("\r\n") + "\r\n";
}

/**
 * Saves a CSV where the user chooses (a Save dialog in the desktop app). Only ever called from an
 * explicit Export click.
 */
export function downloadCsv(fileName: string, csv: string): Promise<string | null> {
  // BOM so Excel reads UTF-8 (µ, °, Ω) correctly.
  return saveAs(fileName, new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" })).catch((e) => {
    notify.error(e);
    return null;
  });
}
