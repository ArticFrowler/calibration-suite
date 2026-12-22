/**
 * Gauge labels for Brother tape printers: the lab's one design (Settings → Labels) filled in for a
 * gauge and laid out on the tape the technician picks. Small tapes put the lines side by side so
 * the text stays readable.
 */
import type { AppSettings, CalibrationAsset, LabelDesign, LabelField, LabelTape } from "../types/metrology";
import type { DbState } from "../data/store";
import { formatDisplayDate } from "./dates";
import { locationLabel } from "../data/views";
import { saveAs } from "./saveFile";

export const TAPES: { value: LabelTape; label: string }[] = [
  { value: "0.375", label: '3/8" (9 mm)' },
  { value: "0.5", label: '1/2" (12 mm)' },
  { value: "0.75", label: '3/4" (18 mm)' },
  { value: "1", label: '1" (24 mm)' },
  { value: "1.5", label: '1-1/2" (36 mm)' },
];

export const LABEL_FIELDS: { value: LabelField; label: string; caption: string }[] = [
  { value: "id", label: "Gauge ID", caption: "ID" },
  { value: "calDate", label: "Calibration date", caption: "CAL" },
  { value: "dueDate", label: "Due date", caption: "DUE" },
  { value: "location", label: "Location", caption: "LOC" },
  { value: "name", label: "Description", caption: "" },
  { value: "serial", label: "Serial number", caption: "S/N" },
  { value: "department", label: "Department", caption: "DEPT" },
  { value: "certNumber", label: "Certificate number", caption: "CERT" },
];

const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export function labelDate(iso: string | undefined, design: Pick<LabelDesign, "dateStyle">, settings: Pick<AppSettings, "dateFormat">): string {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  switch (design.dateStyle) {
    case "iso":
      return `${m[1]}-${m[2]}-${m[3]}`;
    case "us":
      return `${m[2]}/${m[3]}/${m[1]}`;
    case "short":
      return `${m[3]}${MON[Number(m[2]) - 1]}${m[1].slice(2)}`;
    default:
      return formatDisplayDate(iso, settings.dateFormat);
  }
}

export interface LabelLine {
  caption: string;
  text: string;
  heading?: boolean;
}

/** The label's lines for a gauge (after a calibration, pass its new dates). */
export function labelLines(db: Pick<DbState, "locations" | "departments" | "records" | "settings">, asset: CalibrationAsset, design: LabelDesign = db.settings.label): LabelLine[] {
  const cert = db.records.filter((r) => r.active !== false && r.assetId === asset.id).sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt))[0]?.certNumber;
  const value = (f: LabelField): string => {
    switch (f) {
      case "id":
        return asset.id;
      case "name":
        return asset.name;
      case "serial":
        return asset.serial || "—";
      case "calDate":
        return labelDate(asset.lastCal, design, db.settings);
      case "dueDate":
        return labelDate(asset.dueDate, design, db.settings);
      case "location":
        return locationLabel(db.locations, asset.locationId) || "—";
      case "department":
        return db.departments.find((d) => d.id === asset.departmentId)?.name ?? "—";
      case "certNumber":
        return cert ?? "—";
    }
  };
  const lines: LabelLine[] = design.heading.trim() ? [{ caption: "", text: design.heading.trim(), heading: true }] : [];
  for (const f of design.fields) lines.push({ caption: design.captions ? LABEL_FIELDS.find((x) => x.value === f)?.caption ?? "" : "", text: value(f) });
  return lines;
}

/** Inches kept clear at the tape's edges (Brother printers can't print to the edge). */
const EDGE = 0.06;
/** Average width of a character, in em, for Arial (a little generous). */
const EM_PER_CHAR = 0.54;
/** The smallest line height that's still readable (about 6 pt text). */
const MIN_LINE = 0.1;

export interface LabelLayout {
  widthIn: number;
  heightIn: number;
  /** Lines in reading order, as rows of cells. */
  rows: LabelLine[][];
  fontPt: number;
}

/** Fits the lines on the tape: as many rows as the height allows, the rest side by side. */
export function layoutLabel(lines: LabelLine[], tape: LabelTape, lengthIn: number): LabelLayout {
  const heightIn = Number(tape);
  const usable = Math.max(0.1, heightIn - 2 * EDGE);
  const rowsFit = Math.max(1, Math.floor(usable / MIN_LINE));
  const nRows = Math.min(lines.length || 1, rowsFit);
  const cols = Math.ceil(lines.length / nRows) || 1;
  const rows: LabelLine[][] = [];
  for (let r = 0; r < nRows; r++) rows.push(lines.slice(r * cols, r * cols + cols));
  // Text size: the line height, but no wider than the longest row allows (≈0.55 em per character).
  const lineIn = usable / nRows;
  const longest = Math.max(...rows.map((row) => row.reduce((n, c) => n + c.text.length + (c.caption ? c.caption.length + 1 : 0) + 2, 0)), 1);
  const byHeight = Math.min(lineIn * 72 * 0.78, 22);
  // Length 0: as long as the text needs at the size the tape allows (as P-touch's auto length does).
  if (!(lengthIn > 0)) {
    const fontPt = Math.max(4, byHeight);
    const widthIn = Math.max(0.75, Math.ceil((longest * EM_PER_CHAR * (fontPt / 72) + 2 * EDGE) * 20) / 20);
    return { widthIn, heightIn, rows, fontPt: Math.round(fontPt * 10) / 10 };
  }
  const byWidth = ((lengthIn - 2 * EDGE) / (longest * EM_PER_CHAR)) * 72;
  const fontPt = Math.max(4, Math.min(byHeight, byWidth));
  return { widthIn: lengthIn, heightIn, rows, fontPt: Math.round(fontPt * 10) / 10 };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The label as a page to print (one label, the page the size of the label). */
export function labelHtml(l: LabelLayout): string {
  const cell = (c: LabelLine) =>
    `<span class="c${c.heading ? " h" : ""}">${c.caption ? `<b>${esc(c.caption)}</b> ` : ""}${esc(c.text)}</span>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page { size: ${l.widthIn}in ${l.heightIn}in; margin: 0; }
html, body { margin: 0; padding: 0; }
.lbl { width: ${l.widthIn}in; height: ${l.heightIn}in; box-sizing: border-box; padding: ${EDGE}in; display: flex; flex-direction: column; justify-content: space-evenly; font-family: Arial, Helvetica, sans-serif; font-size: ${l.fontPt}pt; line-height: 1.05; color: #000; overflow: hidden; }
.r { display: flex; justify-content: space-between; gap: 0.06in; white-space: nowrap; }
.c { overflow: hidden; text-overflow: clip; }
.c b { font-weight: 700; }
.h { font-weight: 800; letter-spacing: 0.04em; }
</style></head><body><div class="lbl">${l.rows.map((r) => `<div class="r">${r.map(cell).join("")}</div>`).join("")}</div></body></html>`;
}

/** Prints the label through the system print dialog (pick the Brother printer and the tape there). */
export function printLabel(l: LabelLayout): Promise<void> {
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
    frame.srcdoc = labelHtml(l);
    frame.onload = () => {
      const w = frame.contentWindow;
      setTimeout(() => {
        try {
          w?.focus();
          w?.print();
        } finally {
          setTimeout(() => {
            frame.remove();
            resolve();
          }, 1000);
        }
      }, 50);
    };
    document.body.appendChild(frame);
  });
}

/** The label as a PDF the size of the label (for P-touch Editor or another printer). */
export async function saveLabelPdf(l: LabelLayout, name: string): Promise<void> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "in", format: [l.heightIn, l.widthIn], orientation: "landscape" });
  doc.setFontSize(l.fontPt);
  const usable = l.heightIn - 2 * EDGE;
  const step = usable / l.rows.length;
  l.rows.forEach((row, ri) => {
    const y = EDGE + step * ri + step / 2 + (l.fontPt / 72) * 0.35;
    const colW = (l.widthIn - 2 * EDGE) / row.length;
    row.forEach((c, ci) => {
      const x = EDGE + colW * ci;
      let dx = 0;
      if (c.caption) {
        doc.setFont("helvetica", "bold");
        doc.text(c.caption + " ", x, y);
        dx = doc.getTextWidth(c.caption + " ");
      }
      doc.setFont("helvetica", c.heading ? "bold" : "normal");
      doc.text(c.text, x + dx, y, { maxWidth: Math.max(0.1, colW - dx - 0.02) });
    });
  });
  await saveAs(`${name}.pdf`, doc.output("blob"), "application/pdf");
}
