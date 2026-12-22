/**
 * Read helpers: turn stored IDs back into names for screens.
 */
import { stdsOfPoint } from "../utils/standards";
import { sheetUsesStandard } from "../utils/standards";
import {
  AssetView,
  CalibrationAsset,
  CalibrationRecord,
  CalibrationSheetTemplate,
  DueDateStyle,
  Location,
  UncertaintyTable,
} from "../types/metrology";
import { daysBetween, roundDueDateEarlier } from "../utils/dates";
import { deriveStatus, sealedLimit, standardBlockReason } from "../utils/status";
import { activeTableFor, findCoveringEntry } from "../utils/uncertainty";
import { evaluateToleranceFormula } from "../utils/metrologyMath";
import { DbState } from "./store";

/** The names from the top-level location down to this one. */
export function locationPath(locations: Location[], id: string | undefined): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  let cur = locations.find((l) => l.id === id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    names.unshift(cur.name);
    cur = cur.parentId ? locations.find((l) => l.id === cur!.parentId) : undefined;
  }
  return names;
}

/** "Main Lab / Bay A / Shelf 02": the full path, as shown and printed. */
export function locationLabel(locations: Location[], id: string | undefined): string {
  return locationPath(locations, id).join(" / ");
}

/** Every location listed in tree order (each followed by its sub-locations), with its depth. */
export function locationTree(locations: Location[], includeInactive = false): { loc: Location; depth: number; label: string }[] {
  const out: { loc: Location; depth: number; label: string }[] = [];
  const walk = (parentId: string | undefined, depth: number) => {
    locations
      .filter((l) => (l.parentId ?? undefined) === parentId && (includeInactive || l.active))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .forEach((l) => {
        out.push({ loc: l, depth, label: locationLabel(locations, l.id) });
        walk(l.id, depth + 1);
      });
  };
  walk(undefined, 0);
  return out;
}

/** The asset's own due-date style, else its subtype's, else the Settings default (D15). */
export function effectiveDueDateStyle(
  db: DbState,
  asset: Pick<CalibrationAsset, "dueDateStyle" | "typeId" | "subtypeId">
): DueDateStyle {
  if (asset.dueDateStyle) return asset.dueDateStyle;
  const sub = db.taxonomy
    .find((t) => t.id === asset.typeId)
    ?.subtypes.find((s) => s.id === asset.subtypeId);
  return sub?.dueDateStyle ?? db.settings.defaultDueDateStyle;
}

export interface DueDateChangePreview {
  assetId: string;
  name: string;
  oldDue: string;
  newDue: string;
}

/**
 * What a due-date style change would do to each asset: due dates move earlier or stay,
 * never later (D15). `style` undefined = go back to the subtype / Settings default.
 */
export function previewDueDateStyle(
  db: DbState,
  assetIds: string[],
  style: DueDateStyle | undefined
): DueDateChangePreview[] {
  return assetIds
    .map((id) => db.assets.find((a) => a.id === id))
    .filter((a): a is CalibrationAsset => Boolean(a && a.dueDate))
    .map((a) => {
      const newStyle = effectiveDueDateStyle(db, { ...a, dueDateStyle: style });
      return { assetId: a.id, name: a.name, oldDue: a.dueDate, newDue: roundDueDateEarlier(a.dueDate, newStyle) };
    });
}

/**
 * The accreditation check before a send-out (Part E item 6): warns when the contractor doesn't hold
 * an accreditation an asset requires, or holds it but it's expired on the send date.
 */
export function sendOutAccreditationWarnings(
  db: DbState,
  contractorId: string,
  assetIds: string[],
  onDate: string
): string[] {
  const contractor = db.contractors.find((c) => c.id === contractorId);
  if (!contractor) return [];
  const accName = (id: string) => db.accreditations.find((a) => a.id === id)?.name ?? id;
  const warnings: string[] = [];
  for (const assetId of assetIds) {
    const asset = db.assets.find((a) => a.id === assetId);
    for (const req of asset?.accreditationsRequired ?? []) {
      const held = contractor.accreditationsHeld.find((h) => h.accreditationId === req);
      if (!held) warnings.push(`${contractor.name} doesn't hold ${accName(req)}, which ${assetId} requires.`);
      else if (held.expiryDate && held.expiryDate < onDate) {
        warnings.push(`${contractor.name}'s ${accName(req)} expired ${held.expiryDate} (${assetId} requires it).`);
      }
    }
  }
  return warnings;
}

/** Accreditations a contractor holds that are in date on a given day (expiry blank = in date). */
export function validAccreditationIds(db: DbState, contractorId: string, onDate: string): string[] {
  const c = db.contractors.find((x) => x.id === contractorId);
  return (c?.accreditationsHeld ?? [])
    .filter((h) => !h.expiryDate || h.expiryDate >= onDate)
    .map((h) => h.accreditationId);
}

export function userName(db: DbState, userId: string | undefined): string {
  return db.users.find((u) => u.id === userId)?.name ?? "Unknown user";
}

export function buildAssetView(db: DbState, asset: CalibrationAsset, today: string): AssetView {
  const type = db.taxonomy.find((t) => t.id === asset.typeId);
  return {
    ...asset,
    status: deriveStatus(asset, today, db.settings.dueSoonDays, (since) => sealedLimit(since, db.settings.sealedMaxAmount, db.settings.sealedMaxUnit)),
    department: db.departments.find((d) => d.id === asset.departmentId)?.name ?? "",
    toolOwner: db.people.find((p) => p.id === asset.ownerPersonId)?.name ?? "",
    location: locationLabel(db.locations, asset.locationId),
    typeName: type?.name ?? "",
    subtypeName: type?.subtypes.find((s) => s.id === asset.subtypeId)?.name ?? "",
    contractorName: db.contractors.find((c) => c.id === asset.assignedContractorId)?.name,
  };
}

/** Newest record for an asset (dates are YYYY-MM-DD, so they sort as text). */
export function latestRecordFor(
  records: CalibrationRecord[],
  assetId: string
): CalibrationRecord | undefined {
  return records
    .filter((r) => r.assetId === assetId && r.active)
    .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt))[0];
}

/**
 * Whether a standard currently has ISO/IEC 17025 status: taken from its own latest calibration
 * record, so it updates when the standard is recalibrated (G2 step 10).
 */
export function standardHas17025(db: DbState, standardId: string): boolean {
  const acc17025 = db.accreditations.find((a) => a.name === "ISO/IEC 17025")?.id;
  if (!acc17025) return false;
  const latest = latestRecordFor(db.records, standardId);
  return Boolean(latest?.performedUnderAccreditationIds?.includes(acc17025));
}

// ---------------------------------------------------------------------------------------------
// Sheet templates (D4, I1)
// ---------------------------------------------------------------------------------------------

const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase();
export const isWildcardMake = (s: string) => ["", "universal", "any", "all"].includes(norm(s));
export const isWildcardModel = (s: string) => ["", "all models", "any", "all"].includes(norm(s));

/**
 * How well a template fits an asset: 3 = same make and model, 2 = same subtype and make (or any
 * make) with "all models", 1 = same subtype only, 0 = no fit. The run lists them best first.
 */
export function templateMatchScore(
  asset: Pick<CalibrationAsset, "manufacturer" | "model" | "subtypeId">,
  t: Pick<CalibrationSheetTemplate, "make" | "model" | "subtypeId">
): number {
  const makeMatch = norm(t.make) === norm(asset.manufacturer);
  const modelMatch = norm(t.model) === norm(asset.model);
  const sameSubtype = t.subtypeId === asset.subtypeId;
  if (makeMatch && modelMatch) return 3;
  if (sameSubtype && (makeMatch || isWildcardMake(t.make)) && isWildcardModel(t.model)) return 2;
  if (sameSubtype) return 1;
  return 0;
}

/** Number of data points (label rows don't count). */
export function templatePointCount(t: Pick<CalibrationSheetTemplate, "sections">): number {
  return t.sections.reduce((n, s) => n + s.rows.filter((r) => r.rowKind === "datapoint").length, 0);
}

/** The sheet a run would use for this asset: the best fit, then the newest. */
export function bestTemplateFor(
  db: Pick<DbState, "templates">,
  asset: Pick<CalibrationAsset, "manufacturer" | "model" | "subtypeId">
): CalibrationSheetTemplate | undefined {
  let best: CalibrationSheetTemplate | undefined;
  let score = 0;
  for (const t of db.templates) {
    if (!t.active) continue;
    const sc = templateMatchScore(asset, t);
    if (sc > score || (sc === score && sc > 0 && best && t.updatedAt > best.updatedAt)) {
      score = sc;
      best = t;
    }
  }
  return best;
}

/**
 * What uses a template: active assets that would be calibrated on it (it's their best fit),
 * the departments they're in, and the records run on it (any revision).
 */
export function templateUsage(db: DbState, templateId: string): { assetIds: string[]; departmentIds: string[]; recordCount: number } {
  const t = db.templates.find((x) => x.id === templateId);
  if (!t) return { assetIds: [], departmentIds: [], recordCount: 0 };
  const users = db.assets.filter((a) => a.lifecycle === "Active" && a.calRequirement !== "No calibration required" && bestTemplateFor(db, a)?.id === templateId);
  return {
    assetIds: users.map((a) => a.id),
    departmentIds: [...new Set(users.map((a) => a.departmentId).filter((d): d is string => Boolean(d)))],
    recordCount: db.records.filter((r) => r.templateId === templateId).length,
  };
}

/** Every revision of a template, newest first: the current one plus the kept history (I1). */
export function templateRevisions(db: DbState, templateId: string): CalibrationSheetTemplate[] {
  const current = db.templates.filter((t) => t.id === templateId);
  const old = db.templateHistory.filter((t) => t.id === templateId);
  return [...current, ...old].sort((a, b) => b.revision - a.revision);
}

// ---------------------------------------------------------------------------------------------
// Uncertainty table status (D11 rules 1-7)
// ---------------------------------------------------------------------------------------------

export type TableIssueKind = "Missing table" | "Recalibrated" | "Review due" | "Review due soon" | "Doesn't cover" | "Can't read" | "Standard not usable" | "Budget changed";

export interface TableIssue {
  kind: TableIssueKind;
  text: string;
}

export interface TableStatus {
  standardId: string;
  table?: UncertaintyTable;
  issues: TableIssue[];
  /** "OK" when nothing needs attention. */
  status: TableIssueKind | "OK";
}

/** Order the badge shows: the first issue found in this order wins. */
const ISSUE_ORDER: TableIssueKind[] = ["Standard not usable", "Missing table", "Can't read", "Recalibrated", "Budget changed", "Review due", "Doesn't cover", "Review due soon"];

/**
 * Works out what needs attention on one standard's uncertainty table. "Doesn't cover" looks at
 * sheets recommending the standard and at the last 90 days of records where CPU was typed or missing.
 */
export function uncertaintyTableStatus(db: DbState, standardId: string, today: string): TableStatus {
  const std = db.assets.find((a) => a.id === standardId);
  const table = activeTableFor(db.uncertaintyTables, standardId);
  const entries = table?.entries.filter((e) => e.active) ?? [];
  const issues: TableIssue[] = [];

  if (std) {
    const blocked = standardBlockReason(buildAssetView(db, std, today));
    if (blocked) issues.push({ kind: "Standard not usable", text: `The standard is ${blocked}.` });
  }
  // A standard only ever used together with another (thread wires with the length machine) is
  // covered by that one's entries "with" it.
  const partnerEntries = db.uncertaintyTables
    .filter((t) => t.active && t.standardAssetId !== standardId)
    .flatMap((t) => t.entries.filter((e) => e.active && e.withStandards?.includes(standardId)).map((e) => ({ table: t, entry: e })));
  if (!entries.length && !partnerEntries.length) issues.push({ kind: "Missing table", text: "Marked as a standard but has no active entries." });
  for (const e of entries) {
    const ev = evaluateToleranceFormula(e.cpuSpec, Math.max(Math.abs(e.rangeLow), Math.abs(e.rangeHigh)), Math.max(Math.abs(e.rangeLow), Math.abs(e.rangeHigh)), e.unit);
    if (ev.error) issues.push({ kind: "Can't read", text: `${e.functionName} ${e.rangeLow}–${e.rangeHigh} ${e.unit}: "${e.cpuSpec}" (${ev.error}).` });
  }
  // Entries sent from a budget that has been edited since.
  for (const e of entries) {
    if (!e.budgetId) continue;
    const b = db.uncertaintyBudgets.find((x) => x.id === e.budgetId);
    if (b && b.active && !e.source.includes(`v${b.version})`) && !e.source.endsWith(`v${b.version}`))
      issues.push({ kind: "Budget changed", text: `${e.functionName}: budget ${b.id} is now v${b.version}; send it again to update the CPU.` });
  }
  if (table) {
    const latest = latestRecordFor(db.records, standardId);
    if (latest && latest.date > table.effectiveDate)
      issues.push({ kind: "Recalibrated", text: `Calibrated ${latest.date}, after the table's effective date (${table.effectiveDate}). Check it against the new cert.` });
    if (table.reviewByDate) {
      const days = daysBetween(today, table.reviewByDate);
      if (days !== null && days < 0) issues.push({ kind: "Review due", text: `Review was due ${table.reviewByDate}.` });
      else if (days !== null && days <= db.settings.dueSoonDays) issues.push({ kind: "Review due soon", text: `Review due ${table.reviewByDate}.` });
    }
  }
  // Rule 4: sheets that recommend this standard, and recent runs with typed or no CPU.
  const gaps = new Set<string>();
  const stdAsset = db.assets.find((a) => a.id === standardId);
  for (const t of db.templates.filter((x) => x.active && stdAsset && sheetUsesStandard(db, x, stdAsset))) {
    for (const sec of t.sections)
      for (const r of sec.rows) {
        if (r.rowKind !== "datapoint") continue;
        const ok = (c: ReturnType<typeof findCoveringEntry>) => Boolean(c && !("error" in c));
        const covered =
          ok(findCoveringEntry(table, sec.functionName, r.outputNominal, r.outputUnit)) ||
          entries.some((e) => e.withStandards?.length && ok(findCoveringEntry(table, sec.functionName, r.outputNominal, r.outputUnit, e.withStandards))) ||
          partnerEntries.some(({ table: pt, entry }) =>
            ok(findCoveringEntry(pt, sec.functionName, r.outputNominal, r.outputUnit, entry.withStandards!.filter((x) => x !== pt.standardAssetId)))
          );
        if (!covered) gaps.add(`${sec.functionName} at ${r.outputNominal} ${r.outputUnit} (${t.name})`);
      }
  }
  const since = addDays(today, -90);
  for (const rec of db.records.filter((r) => r.active && r.date >= since)) {
    for (const p of rec.testPoints) {
      if (!stdsOfPoint(p).includes(standardId) || p.rowKind !== "datapoint") continue;
      if (p.cpuSource?.kind === "Typed" || (rec.settingsSnapshot?.uncertaintyOn && (!p.cpuSource || p.cpuSource.kind === "None")))
        gaps.add(`${p.sectionName} at ${p.nominal} ${p.unit} (${p.cpuSource?.kind === "Typed" ? "typed" : "no CPU"} on ${rec.recordId})`);
    }
  }
  if (gaps.size) {
    const list = [...gaps];
    issues.push({ kind: "Doesn't cover", text: `No entry covers ${list.slice(0, 4).join("; ")}${list.length > 4 ? `; and ${list.length - 4} more` : ""}.` });
  }

  const worst = ISSUE_ORDER.find((k) => issues.some((i) => i.kind === k));
  return { standardId, table, issues, status: worst ?? "OK" };
}

/** Standards whose tables need attention (everything but OK and "Review due soon"). */
export function tablesNeedingAttention(db: DbState, today: string): TableStatus[] {
  return db.assets
    .filter((a) => a.isStandard && a.lifecycle === "Active")
    .map((a) => uncertaintyTableStatus(db, a.id, today))
    .filter((s) => s.status !== "OK" && s.status !== "Review due soon");
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
