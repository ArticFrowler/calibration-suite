/**
 * What a calibration certificate shows, worked out once and used by the on-screen certificate, the
 * printed one and the PDF, so the three can never disagree (D7 step 5, D9, D10, G2 step 9).
 */
import { saveAs } from "./saveFile";
import { stdsOfPoint } from "./standards";
import type { jsPDF as JsPdf } from "jspdf";
import { CalibrationRecord, TestPoint } from "../types/metrology";
import { DbState } from "../data/store";
import { userName } from "../data/views";
import { fileDataUrl } from "../data/files";
import { formatMetrologyNumber, toleranceLimits } from "./metrologyMath";
import { formatDisplayDate } from "./dates";

export interface CertStandard {
  id: string;
  name: string;
  cert?: string;
  due?: string;
  has17025?: boolean;
}

export interface CertRow {
  /** Section heading rows have only `section`. */
  section?: string;
  id?: string;
  point?: string;
  nominal?: string;
  limits?: string;
  asFound?: string;
  asFoundFail?: boolean;
  asLeft?: string;
  asLeftFail?: boolean;
  mu?: string;
  poc?: string;
  flag?: "Warning" | "Needs review";
  tur?: string;
  turLow?: boolean;
}

export interface CertModel {
  record: CalibrationRecord;
  companyName: string;
  companyAddress: string;
  logoId?: string;
  showMu: boolean;
  showPoc: boolean;
  nistPrints: boolean;
  anyAsterisk: boolean;
  contractorName?: string;
  accreditations: string[];
  certFileId?: string;
  certFileName?: string;
  templateText?: string;
  standards: CertStandard[];
  rows: CertRow[];
  reviewedText?: string;
  calibratedBy: string;
  date: (iso?: string) => string;
}

const pct = (v?: number) => (v === undefined ? "—" : `${(v * 100).toFixed(v > 0.999 ? 2 : 1)}%`);

function limitsText(p: TestPoint) {
  if (p.lowLimit === undefined || p.highLimit === undefined) return `±${p.tolerancePlusMinus}`;
  const l = toleranceLimits(p.nominal, p.tolerancePlusMinus, p.resolution, p.toleranceDirection);
  return `${l.lowText} – ${l.highText}`;
}

export function certificateModel(db: DbState, record: CalibrationRecord): CertModel {
  const { companyName, companyAddress, companyLogoId, uncertaintyOn, pocOn, dateFormat, turMinimum } = db.settings;
  const pts = record.testPoints.filter((p) => p.rowKind !== "label");
  const showMu = uncertaintyOn && record.settingsSnapshot?.uncertaintyOn !== false && pts.some((p) => (p.mu ?? 0) > 0);
  const showPoc = showMu && pocOn && Boolean(record.settingsSnapshot?.pocOn) && pts.some((p) => p.poc !== undefined || p.pocFound !== undefined);
  const nistPrints = pts.some((p) => p.standardHas17025);
  const contractor = db.contractors.find((c) => c.id === record.performedByContractorId);
  const certFile = db.attachments.find((a) => a.active && a.owner.type === "Calibration Record" && a.owner.id === record.recordId && a.kind === "Certificate");
  const template = [...db.templates, ...db.templateHistory].find((t) => t.id === record.templateId && t.revision === record.templateRevision);
  const logo = db.attachments.find((a) => a.id === companyLogoId && a.active);

  // Standards used, from the per-point snapshots (G2 step 7), so later changes never alter this cert.
  const standards = Array.from(new Set(pts.flatMap((p) => stdsOfPoint(p)))).map((id) => {
    const p = pts.find((x) => stdsOfPoint(x).includes(id))!;
    const snap = p.standardsSnapshot?.find((x) => x.id === id);
    const a = db.assets.find((x) => x.id === id);
    return snap
      ? { id, name: a ? `${a.manufacturer} ${a.model}` : "", cert: snap.cert, due: snap.due, has17025: snap.has17025 }
      : { id, name: a ? `${a.manufacturer} ${a.model}` : "", cert: p.standardCertSnapshot, due: p.standardDueSnapshot, has17025: p.standardHas17025 };
  });

  const rows: CertRow[] = [];
  let last = "";
  for (const p of pts) {
    if (p.sectionName !== last) rows.push({ section: p.sectionName });
    last = p.sectionName;
    const flag = p.flagLeft ?? p.flagFound;
    // Checks, written-down values and untoleranced calculations: shown as recorded.
    if (p.rowKind === "check" || p.rowKind === "input" || (p.rowKind === "calc" && !p.toleranceSpec.trim())) {
      const unit = p.rowKind === "check" ? "" : ` ${p.unit}`;
      rows.push({
        id: p.id,
        point: p.parameter,
        nominal: p.rowKind === "check" ? "Check" : p.rowKind === "calc" ? `= ${p.formula ?? ""}` : "Recorded",
        limits: p.rowKind === "check" ? "Pass" : "—",
        asFound: `${p.asFound}${p.asFound && p.rowKind !== "check" ? unit : ""}`.trim(),
        asFoundFail: p.asFoundResult === "Fail",
        asLeft: `${p.asLeft}${p.asLeft && p.rowKind !== "check" ? unit : ""}`.trim(),
        asLeftFail: p.asLeftResult === "Fail",
        mu: "—",
        poc: "—",
      });
      continue;
    }
    rows.push({
      id: p.id,
      point: `${p.parameter}${nistPrints && p.standardHas17025 === false ? " *" : ""}`,
      nominal: `${p.nominal} ${p.unit}`.trim(),
      limits: limitsText(p),
      asFound: `${p.asFound ?? ""}${p.asFoundResult === "Fail" ? " OOT" : ""}`,
      asFoundFail: p.asFoundResult === "Fail",
      asLeft: `${p.asLeft ?? ""}${p.asLeftResult === "Fail" ? " OOT" : ""}`,
      asLeftFail: p.asLeftResult === "Fail",
      mu: p.mu !== undefined ? `±${formatMetrologyNumber(p.mu, 2)}` : "—",
      poc: `${pct(p.poc ?? p.pocFound)}${flag === "Needs review" ? " R" : flag ? " W" : ""}`,
      flag: flag as CertRow["flag"],
      tur: p.tur !== undefined ? `${p.tur >= 100 ? Math.round(p.tur) : p.tur.toFixed(1)}:1` : undefined,
      turLow: p.tur !== undefined && turMinimum > 0 && p.tur < turMinimum,
    });
  }

  const date = (iso?: string) => formatDisplayDate(iso, dateFormat);
  return {
    record,
    companyName,
    companyAddress,
    logoId: logo?.id,
    showMu,
    showPoc,
    nistPrints,
    anyAsterisk: nistPrints && pts.some((p) => p.standardHas17025 === false),
    contractorName: contractor?.name,
    accreditations: (record.performedUnderAccreditationIds ?? []).map((id) => db.accreditations.find((a) => a.id === id)?.name ?? id),
    certFileId: certFile?.id,
    certFileName: certFile?.fileName,
    templateText: template ? `${template.name} · Rev ${template.revision}` : undefined,
    standards,
    rows,
    reviewedText: record.reviewedAt ? `Reviewed ${date(record.reviewedAt)} by ${userName(db, record.reviewedBy ?? "")}: ${record.reviewNote ?? ""}` : undefined,
    calibratedBy: contractor ? contractor.name : record.technician,
    date,
  };
}

export const certFileName = (m: CertModel) => `${m.record.certNumber} ${m.record.assetId}.pdf`.replace(/[^\w .-]/g, "-");

/**
 * Builds the certificate as a real PDF (vector text and tables, US Letter). The libraries load only
 * when someone saves a PDF.
 */
export async function buildCertificatePdf(m: CertModel): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc: JsPdf = new jsPDF({ unit: "pt", format: "letter" });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 40;
  const r = m.record;
  const grey = (n: number) => doc.setTextColor(n, n, n);
  let y = M;

  // Header: logo, company, title on the left; certificate number and dates on the right.
  const logo = await fileDataUrl(m.logoId);
  let left = M;
  if (logo) {
    try {
      const props = doc.getImageProperties(logo);
      const h = 40;
      const w = Math.min(120, (props.width / props.height) * h);
      doc.addImage(logo, props.fileType, M, y, w, h);
      left = M + w + 12;
    } catch {
      // A logo that can't be read is left off.
    }
  }
  doc.setFont("helvetica", "normal").setFontSize(8);
  grey(110);
  doc.text((m.companyName || "Company name not set").toUpperCase(), left, y + 8);
  if (m.companyAddress) doc.text(m.companyAddress, left, y + 18);
  grey(20);
  doc.setFont("helvetica", "bold").setFontSize(15);
  doc.text("CERTIFICATE OF CALIBRATION", left, y + (m.companyAddress ? 36 : 28));
  doc.setFont("courier", "bold").setFontSize(10);
  doc.text(r.certNumber, W - M, y + 8, { align: "right" });
  doc.setFont("courier", "normal").setFontSize(8.5);
  grey(80);
  doc.text(`Calibrated ${m.date(r.date)}`, W - M, y + 20, { align: "right" });
  if (r.sealed) doc.text("Sealed: period starts when opened", W - M, y + 31, { align: "right" });
  else if (r.nextDueDate) doc.text(`Next due ${m.date(r.nextDueDate)}`, W - M, y + 31, { align: "right" });
  y += 48;
  doc.setDrawColor(20).setLineWidth(1.5).line(M, y, W - M, y);
  y += 16;

  // Item and result, side by side.
  const pairs = (title: string, items: [string, string][], x: number, width: number, startY: number) => {
    let yy = startY;
    doc.setFont("helvetica", "bold").setFontSize(7.5);
    grey(120);
    doc.text(title.toUpperCase(), x, yy);
    yy += 12;
    for (const [k, v] of items) {
      doc.setFont("helvetica", "normal").setFontSize(8.5);
      grey(90);
      doc.text(k, x, yy);
      grey(20);
      const lines = doc.splitTextToSize(v, width * 0.62);
      doc.text(lines, x + width, yy, { align: "right" });
      yy += 11 * lines.length + 3;
      doc.setDrawColor(225).setLineWidth(0.5).line(x, yy - 8, x + width, yy - 8);
    }
    return yy;
  };
  const colW = (W - 2 * M - 24) / 2;
  const item: [string, string][] = [
    ["Asset ID", r.assetId],
    ["Description", r.assetName],
    ["Make / model", r.assetModel],
    ["Serial", r.serial || "—"],
  ];
  if (r.procedureSnapshot) item.push(["Procedure", r.procedureSnapshot]);
  if (m.templateText) item.push(["Data sheet", m.templateText]);
  const result: [string, string][] = [
    ["As found", r.asFoundStatus ?? "—"],
    ["As left", r.overallStatus],
    ["Calibrated by", m.calibratedBy],
  ];
  if (m.contractorName) result.push(["Their certificate", r.certNumber]);
  result.push([
    "Conditions",
    `${r.tempC.toFixed(1)} °C, ${r.humidityPct.toFixed(0)} % RH${r.conditionsEnd ? ` to ${r.conditionsEnd.tempC.toFixed(1)} °C, ${r.conditionsEnd.humidityPct.toFixed(0)} % RH` : ""}`,
  ]);
  y = Math.max(pairs("Item calibrated", item, M, colW, y), pairs("Result", result, M + colW + 24, colW, y)) + 6;

  const tableStyle = {
    theme: "grid" as const,
    styles: { font: "helvetica", fontSize: 8, cellPadding: 3, lineColor: 205, lineWidth: 0.5, textColor: 25 },
    headStyles: { fillColor: 242, textColor: 25, fontStyle: "bold" as const },
    margin: { left: M, right: M, top: M, bottom: 50 },
  };
  const heading = (text: string) => {
    doc.setFont("helvetica", "bold").setFontSize(7.5);
    grey(120);
    doc.text(text.toUpperCase(), M, y);
    y += 5;
  };
  const after = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 16;

  if (m.standards.length) {
    heading("Standards used");
    autoTable(doc, {
      ...tableStyle,
      startY: y,
      head: [["Standard", "Its certificate", "Due", "ISO/IEC 17025"]],
      body: m.standards.map((s) => [`${s.id} ${s.name}`, s.cert || "—", s.due ? m.date(s.due) : "—", s.has17025 ? "Yes" : "No"]),
    });
    y = after();
  }

  if (m.rows.length) {
    heading(`Measurements${m.showMu ? " (uncertainty at k = 2, about 95% confidence)" : ""}`);
    const head = ["Point", "Nominal", "Limits", "As found", "As left", ...(m.showMu ? ["Uncertainty"] : []), ...(m.showPoc ? ["PoC"] : [])];
    const cols = head.length;
    autoTable(doc, {
      ...tableStyle,
      startY: y,
      head: [head],
      body: m.rows.map((row) =>
        row.section !== undefined
          ? [{ content: row.section, colSpan: cols, styles: { fontStyle: "bold" as const, fillColor: 250 } }]
          : [row.point!, row.nominal!, row.limits!, row.asFound!, row.asLeft!, ...(m.showMu ? [row.mu!] : []), ...(m.showPoc ? [row.poc!] : [])]
      ),
      columnStyles: Object.fromEntries(Array.from({ length: cols - 1 }, (_, i) => [i + 1, { halign: "right" as const, font: "courier" }])),
      didParseCell: (d) => {
        if (d.section !== "body") return;
        const row = m.rows[d.row.index];
        if (!row || row.section !== undefined) return;
        if ((d.column.index === 3 && row.asFoundFail) || (d.column.index === 4 && row.asLeftFail)) {
          d.cell.styles.textColor = [185, 28, 28];
          d.cell.styles.fontStyle = "bold";
        }
        if (m.showPoc && d.column.index === cols - 1 && row.flag) d.cell.styles.textColor = row.flag === "Needs review" ? [194, 65, 12] : [180, 83, 9];
      },
    });
    y = after();
    if (m.showPoc) {
      doc.setFont("helvetica", "normal").setFontSize(7.5);
      grey(110);
      doc.text("PoC: probability the reading is in tolerance. W = below the warning level, R = below the review level.", M, y - 8);
      y += 4;
    }
  } else {
    doc.setFont("helvetica", "normal").setFontSize(9);
    grey(25);
    const text = `Calibrated by ${m.calibratedBy}${m.accreditations.length ? ` under ${m.accreditations.join(", ")}` : ""}. The measurement data are on their certificate${m.certFileName ? ` (${m.certFileName})` : ""}.`;
    const lines = doc.splitTextToSize(text, W - 2 * M);
    doc.text(lines, M, y + 4);
    y += lines.length * 12 + 14;
  }

  if (r.notes) {
    heading("Notes");
    doc.setFont("helvetica", "normal").setFontSize(9);
    grey(25);
    const lines = doc.splitTextToSize(r.notes, W - 2 * M);
    if (y + lines.length * 12 > H - 110) {
      doc.addPage();
      y = M;
    }
    doc.text(lines, M, y + 8);
    y += lines.length * 12 + 12;
  }

  // Footer block: traceability, review, signature. On a new page if it doesn't fit.
  const foot: string[] = [];
  if (m.nistPrints) foot.push("Measurements are traceable to NIST through standards calibrated under ISO/IEC 17025.");
  if (m.anyAsterisk) foot.push("* Not traceable through a 17025-accredited standard.");
  if (r.needsReview) foot.push("Needs review: one or more readings are close to a limit.");
  if (m.reviewedText) foot.push(m.reviewedText);
  const footLines = foot.flatMap((f) => doc.splitTextToSize(f, (W - 2 * M) * 0.6) as string[]);
  if (y + 40 + footLines.length * 10 > H - 40) {
    doc.addPage();
    y = M;
  }
  doc.setDrawColor(200).setLineWidth(0.5).line(M, y, W - M, y);
  y += 14;
  doc.setFont("helvetica", "normal").setFontSize(7.5);
  grey(90);
  doc.text(footLines, M, y);
  doc.setFont("courier", "bold").setFontSize(10);
  grey(20);
  doc.text(`/s/ ${r.technician}`, W - M, y + 10, { align: "right" });
  doc.setDrawColor(150).line(W - M - 150, y + 14, W - M, y + 14);
  doc.setFont("helvetica", "normal").setFontSize(7.5);
  grey(120);
  doc.text("Calibrated by", W - M, y + 24, { align: "right" });

  // Page numbers and the certificate number on every page.
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal").setFontSize(7);
    grey(140);
    doc.text(`${r.certNumber} · ${r.assetId}`, M, H - 22);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 22, { align: "right" });
  }
  return doc.output("blob");
}

/** Saves a file where the user chooses (Save dialog in the desktop app). */
export function saveBlob(name: string, blob: Blob) {
  return saveAs(name, blob);
}
