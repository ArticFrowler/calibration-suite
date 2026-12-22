import type { DbState } from "../data/store";
import type { AssetView, CalibrationRecord } from "../types/metrology";
import { daysBetween } from "./dates";
import { formatMoney } from "./purchasing";

/**
 * Reports: each one is a table (columns + rows of text) with a few headline numbers, so the page
 * can show, print and export any of them the same way.
 */

export type ReportId = "savings" | "calibrated" | "overdue" | "due-soon" | "oot" | "spend" | "checked-out" | "repairs";

export const REPORTS: { id: ReportId; label: string; hint: string; period: boolean }[] = [
  { id: "savings", label: "In-house savings", hint: "Calibrations done in house, priced at what an outside lab would charge, less bench time at the labor rate.", period: true },
  { id: "calibrated", label: "Gauges calibrated", hint: "Every calibration recorded in the period, in house and outside.", period: true },
  { id: "overdue", label: "Overdue now", hint: "Active assets past their due date.", period: false },
  { id: "due-soon", label: "Coming due", hint: "Active assets due within the next N days.", period: false },
  { id: "oot", label: "Found out of tolerance", hint: "Calibrations in the period where the As Found was out of tolerance.", period: true },
  { id: "checked-out", label: "Checked out now", hint: "Gauges lent out and not back yet, with who has them and when they're due back.", period: false },
  { id: "repairs", label: "Repairs and damage", hint: "Repairs, adjustments and damage logged in the period, with costs.", period: true },
  { id: "spend", label: "Spend by vendor", hint: "Invoices dated in the period (not void), by vendor.", period: true },
];

export interface ReportHeadline {
  label: string;
  value: string;
  tone?: "good" | "bad" | "warn";
}

export interface ReportResult {
  columns: string[];
  /** Columns that hold numbers or money, right-aligned. */
  numeric: number[];
  rows: string[][];
  /** Asset ID per row when the row is about one asset (to open it). */
  assetIds?: (string | undefined)[];
  /** Which column holds the asset ID. */
  assetCol?: number;
  headlines: ReportHeadline[];
  /** A note under the table (e.g. assets left out and why). */
  note?: string;
}

export interface ReportInput {
  from: string;
  to: string;
  today: string;
  dueWithinDays: number;
}

const inHouse = (r: CalibrationRecord) => !r.performedByContractorId;
const inPeriod = (r: CalibrationRecord, i: ReportInput) => r.active && r.date >= i.from && r.date <= i.to;

/** Bench minutes for a record: the time on the sheet, else the sheet's time per unit. */
export function benchMinutes(db: Pick<DbState, "templates" | "templateHistory">, r: CalibrationRecord): number | undefined {
  if (r.durationSeconds && r.durationSeconds > 0) return r.durationSeconds / 60;
  const t = [...db.templates, ...db.templateHistory].find((x) => x.id === r.templateId);
  return t?.minutesPerUnit;
}

export function buildReport(id: ReportId, db: DbState, assets: AssetView[], i: ReportInput): ReportResult {
  const cur = db.settings.currencySymbol;
  const m = (c: number) => formatMoney(Math.round(c), cur);
  const typeOf = (a?: AssetView) => (a ? `${a.typeName ?? ""}${a.subtypeName ? ` › ${a.subtypeName}` : ""}` : "");
  const assetOf = (id: string) => assets.find((a) => a.id === id);
  const deptOf = (a?: AssetView) => db.departments.find((d) => d.id === a?.departmentId)?.name ?? "";

  switch (id) {
    case "savings": {
      const rate = db.settings.laborRatePerHour || 0;
      const recs = db.records.filter((r) => inPeriod(r, i) && inHouse(r)).sort((a, b) => a.date.localeCompare(b.date));
      let outside = 0;
      let labor = 0;
      let priced = 0;
      const unpriced: string[] = [];
      const rows: string[][] = [];
      const ids: string[] = [];
      for (const r of recs) {
        const a = assetOf(r.assetId);
        const price = a?.estimatedCostCents;
        const mins = benchMinutes(db, r);
        const laborCents = mins !== undefined ? (mins / 60) * rate * 100 : 0;
        if (price === undefined) unpriced.push(r.assetId);
        else {
          outside += price;
          labor += laborCents;
          priced += 1;
        }
        ids.push(r.assetId);
        rows.push([
          r.date,
          r.assetId,
          r.assetName,
          r.certNumber,
          mins !== undefined ? `${Math.round(mins)} min` : "—",
          price !== undefined ? m(price) : "not set",
          price !== undefined ? m(laborCents) : "—",
          price !== undefined ? m(price - laborCents) : "—",
        ]);
      }
      return {
        columns: ["Date", "Asset", "Description", "Certificate", "Bench time", "Outside price", "Labor", "Saved"],
        numeric: [4, 5, 6, 7],
        rows,
        assetIds: ids,
        assetCol: 1,
        headlines: [
          { label: "Saved", value: m(outside - labor), tone: outside - labor >= 0 ? "good" : "bad" },
          { label: "In-house calibrations", value: String(recs.length) },
          { label: "Outside labs would charge", value: m(outside) },
          { label: `Labor at ${cur}${rate}/h`, value: m(labor) },
        ],
        note: unpriced.length
          ? `${unpriced.length} calibration${unpriced.length === 1 ? " has" : "s have"} no outside price on the asset (${[...new Set(unpriced)].slice(0, 6).join(", ")}${unpriced.length > 6 ? "…" : ""}); set it on the asset to count ${unpriced.length === 1 ? "it" : "them"}.`
          : priced
            ? undefined
            : undefined,
      };
    }
    case "calibrated": {
      const recs = db.records.filter((r) => inPeriod(r, i)).sort((a, b) => a.date.localeCompare(b.date));
      const fails = recs.filter((r) => r.overallStatus === "Fail").length;
      return {
        columns: ["Date", "Asset", "Description", "Discipline", "Result", "As found", "By", "Certificate"],
        numeric: [],
        rows: recs.map((r) => {
          const a = assetOf(r.assetId);
          return [r.date, r.assetId, r.assetName, typeOf(a), r.overallStatus, r.asFoundStatus ?? "", inHouse(r) ? r.technician : (db.contractors.find((c) => c.id === r.performedByContractorId)?.name ?? "Outside"), r.certNumber];
        }),
        assetIds: recs.map((r) => r.assetId),
        assetCol: 1,
        headlines: [
          { label: "Calibrated", value: String(recs.length) },
          { label: "In house", value: String(recs.filter(inHouse).length) },
          { label: "Outside", value: String(recs.filter((r) => !inHouse(r)).length) },
          { label: "Failed", value: String(fails), tone: fails ? "bad" : undefined },
        ],
      };
    }
    case "overdue":
    case "due-soon": {
      const list = assets
        .filter((a) => a.lifecycle === "Active" && a.calRequirement !== "No calibration required")
        .filter((a) => (id === "overdue" ? a.status === "Overdue" : a.dueDate >= i.today && (daysBetween(i.today, a.dueDate) ?? 0) <= i.dueWithinDays && a.status !== "Overdue"))
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      return {
        columns: ["Asset", "Description", "Discipline", "Due", id === "overdue" ? "Days overdue" : "Days left", "Department", "Location", "Calibrated by"],
        numeric: [4],
        rows: list.map((a) => [
          a.id,
          a.name,
          typeOf(a),
          a.dueDate,
          String(Math.abs(daysBetween(i.today, a.dueDate) ?? 0)),
          a.department || deptOf(a),
          a.location,
          a.calibrationProvider === "External" ? (db.contractors.find((c) => c.id === a.assignedContractorId)?.name ?? "Outside") : "In house",
        ]),
        assetIds: list.map((a) => a.id),
        assetCol: 0,
        headlines: [
          { label: id === "overdue" ? "Overdue" : `Due within ${i.dueWithinDays} days`, value: String(list.length), tone: id === "overdue" && list.length ? "bad" : list.length ? "warn" : undefined },
          { label: "In house", value: String(list.filter((a) => a.calibrationProvider !== "External").length) },
          { label: "Outside", value: String(list.filter((a) => a.calibrationProvider === "External").length) },
        ],
      };
    }
    case "checked-out": {
      const loans = db.checkOuts.filter((c) => !c.returnedAt && assetOf(c.assetId)).sort((a, b) => (a.expectedReturn ?? "9999").localeCompare(b.expectedReturn ?? "9999"));
      const late = (c: (typeof loans)[number]) => !!c.expectedReturn && c.expectedReturn < i.today;
      return {
        columns: ["Asset", "Description", "With", "Department", "Out since", "Due back", "Days late"],
        numeric: [6],
        rows: loans.map((c) => {
          const a = assetOf(c.assetId)!;
          const p = db.people.find((x) => x.id === c.personId);
          return [a.id, a.name, p?.name ?? "", db.departments.find((d) => d.id === p?.departmentId)?.name ?? "", c.outAt.slice(0, 10), c.expectedReturn ?? "", late(c) ? String(daysBetween(c.expectedReturn!, i.today) ?? 0) : ""];
        }),
        assetIds: loans.map((c) => c.assetId),
        assetCol: 0,
        headlines: [
          { label: "Checked out", value: String(loans.length) },
          { label: "Late back", value: String(loans.filter(late).length), tone: loans.some(late) ? "bad" : undefined },
        ],
      };
    }
    case "repairs": {
      const evs = db.assetEvents.filter((e) => e.active && e.kind !== "Inspection" && e.kind !== "Other" && e.date >= i.from && e.date <= i.to && assetOf(e.assetId)).sort((a, b) => a.date.localeCompare(b.date));
      const total = evs.reduce((n, e) => n + (e.costCents ?? 0), 0);
      return {
        columns: ["Date", "Asset", "Description", "What", "Details", "Cost"],
        numeric: [5],
        rows: evs.map((e) => [e.date, e.assetId, assetOf(e.assetId)?.name ?? "", e.kind, e.description, e.costCents ? m(e.costCents) : ""]),
        assetIds: evs.map((e) => e.assetId),
        assetCol: 1,
        headlines: [
          { label: "Entries", value: String(evs.length) },
          { label: "Damage", value: String(evs.filter((e) => e.kind === "Damage").length), tone: evs.some((e) => e.kind === "Damage") ? "warn" : undefined },
          { label: "Cost", value: m(total) },
        ],
      };
    }
    case "oot": {
      const recs = db.records.filter((r) => inPeriod(r, i) && r.asFoundStatus === "Out of Tolerance").sort((a, b) => a.date.localeCompare(b.date));
      return {
        columns: ["Date", "Asset", "Description", "Discipline", "Points out", "Result after", "Certificate"],
        numeric: [4],
        rows: recs.map((r) => [
          r.date,
          r.assetId,
          r.assetName,
          typeOf(assetOf(r.assetId)),
          String(r.testPoints.filter((p) => p.asFoundResult === "Fail").length),
          r.overallStatus,
          r.certNumber,
        ]),
        assetIds: recs.map((r) => r.assetId),
        assetCol: 1,
        headlines: [
          { label: "Found out of tolerance", value: String(recs.length), tone: recs.length ? "bad" : "good" },
          { label: "Calibrations in period", value: String(db.records.filter((r) => inPeriod(r, i)).length) },
        ],
      };
    }
    case "spend": {
      const invs = db.invoices.filter((x) => x.status !== "Void" && x.invoiceDate >= i.from && x.invoiceDate <= i.to);
      const by = new Map<string, { n: number; total: number; paid: number }>();
      for (const v of invs) {
        const e = by.get(v.vendorId) ?? { n: 0, total: 0, paid: 0 };
        e.n += 1;
        e.total += v.amountCents;
        if (v.status === "Paid") e.paid += v.amountCents;
        by.set(v.vendorId, e);
      }
      const rows = [...by.entries()].sort((a, b) => b[1].total - a[1].total);
      const total = invs.reduce((n, v) => n + v.amountCents, 0);
      return {
        columns: ["Vendor", "Invoices", "Total", "Paid", "Unpaid"],
        numeric: [1, 2, 3, 4],
        rows: rows.map(([vid, e]) => [db.contractors.find((c) => c.id === vid)?.name ?? vid, String(e.n), m(e.total), m(e.paid), m(e.total - e.paid)]),
        headlines: [
          { label: "Invoiced", value: m(total) },
          { label: "Invoices", value: String(invs.length) },
          { label: "Vendors", value: String(rows.length) },
        ],
      };
    }
  }
}

/** The report as CSV text. */
export function reportCsv(r: ReportResult): string {
  const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [r.columns, ...r.rows].map((row) => row.map(q).join(",")).join("\n");
}
