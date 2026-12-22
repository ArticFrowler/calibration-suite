/**
 * Asset import and export (G4). Export writes the same columns the import reads, so an exported
 * file can be edited in Excel and imported back. The import checks every row first (a dry run)
 * and the same field rules as the form (utils/validation.ts).
 */
import { AssetView, DueDateStyle, EquipmentType } from "../types/metrology";
import { ImportRow } from "../data/api";
import { DbState } from "../data/store";
import { formatLocalDate, todayLocal } from "./dates";
import { validateAsset } from "./validation";
import { knownMakes, knownModels, similarTo } from "./catalog";

export interface ImportField {
  key: string;
  label: string;
  required?: boolean;
  /** Other header names that match this field automatically. */
  aliases: string[];
}

export const IMPORT_FIELDS: ImportField[] = [
  { key: "id", label: "Asset ID", required: true, aliases: ["id", "asset", "asset id", "asset tag", "tag", "gage id", "gauge id", "gage no", "gauge number"] },
  { key: "name", label: "Description", required: true, aliases: ["description", "name", "desc", "gage description", "gauge description"] },
  { key: "manufacturer", label: "Manufacturer", aliases: ["manufacturer", "make", "mfr", "mfg"] },
  { key: "model", label: "Model", required: true, aliases: ["model", "model number", "model no", "part number"] },
  { key: "serial", label: "Serial", aliases: ["serial", "serial number", "serial no", "s/n", "sn"] },
  { key: "type", label: "Discipline", aliases: ["discipline", "type", "equipment type", "category"] },
  { key: "subtype", label: "Sub-discipline", aliases: ["sub-discipline", "sub discipline", "subtype", "sub type", "gage type", "gauge type"] },
  { key: "department", label: "Department", aliases: ["department", "dept"] },
  { key: "owner", label: "Owner", aliases: ["owner", "tool owner", "assigned to", "custodian", "responsible"] },
  { key: "location", label: "Location", aliases: ["location", "loc", "storage location"] },
  { key: "intervalMonths", label: "Interval (months)", aliases: ["interval", "interval (months)", "interval months", "cal interval", "frequency"] },
  { key: "lastCal", label: "Last calibrated", aliases: ["last cal", "last calibrated", "last calibration", "cal date", "calibration date"] },
  { key: "dueDate", label: "Due date", aliases: ["due", "due date", "next due", "next cal", "cal due"] },
  { key: "dueDateStyle", label: "Due-date style", aliases: ["due-date style", "due date style"] },
  { key: "resolution", label: "Resolution", aliases: ["resolution", "res", "graduation"] },
  { key: "resolutionUnit", label: "Resolution unit", aliases: ["resolution unit", "res unit", "unit", "units"] },
  { key: "isStandard", label: "Is a standard", aliases: ["is a standard", "standard", "reference standard"] },
  { key: "contractor", label: "Contractor", aliases: ["contractor", "vendor", "outside lab", "calibrated by"] },
  { key: "rfidTag", label: "RFID / barcode tag", aliases: ["rfid", "rfid tag", "barcode", "rfid / barcode tag"] },
  { key: "legacyId", label: "Legacy ID", aliases: ["legacy id", "old id", "previous id"] },
];

const norm = (s: string) => s.trim().toLowerCase().replace(/[_\s]+/g, " ");

/** Guesses which CSV column feeds each field, from the header names. -1 = not mapped. */
export function guessMapping(header: string[]): Record<string, number> {
  const mapping: Record<string, number> = {};
  const used = new Set<number>();
  for (const f of IMPORT_FIELDS) {
    const names = [norm(f.label), ...f.aliases.map(norm)];
    const idx = header.findIndex((h, i) => !used.has(i) && names.includes(norm(h)));
    mapping[f.key] = idx;
    if (idx >= 0) used.add(idx);
  }
  return mapping;
}

/** Reads YYYY-MM-DD, M/D/YYYY, M/D/YY or M-D-YYYY. Null if it can't. */
export function parseFlexibleDate(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return check(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(t);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return check(y, +m[1], +m[2]);
  }
  return null;
  function check(y: number, mo: number, d: number) {
    const date = new Date(y, mo - 1, d);
    return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? formatLocalDate(date) : null;
  }
}

export type RowState = "Ready" | "Needs fix";

export interface CheckedRow {
  line: number;
  state: RowState;
  problems: string[];
  /** Notes that don't block, e.g. "new department will be added". */
  notes: string[];
  row?: ImportRow;
  /** The raw cells, for "download problem rows". */
  cells: string[];
}

function findSubtype(taxonomy: EquipmentType[], typeName: string, subtypeName: string) {
  const types = typeName ? taxonomy.filter((t) => norm(t.name) === norm(typeName)) : taxonomy;
  for (const t of types) {
    const s = t.subtypes.find((st) => norm(st.name) === norm(subtypeName));
    if (s) return { type: t, sub: s };
  }
  return null;
}

/**
 * The dry run: checks every row and builds what would be saved. Nothing is saved here.
 * `fallbackSubtypeId` is used when the file has no Subtype column.
 */
export function checkImportRows(
  db: DbState,
  rows: string[][],
  mapping: Record<string, number>,
  fallback: { typeId: string; subtypeId: string }
): CheckedRow[] {
  const existingIds = db.assets.map((a) => a.id);
  const makes = knownMakes(db);
  const allModels = knownModels(db, "");
  const seenInFile = new Map<string, number>();
  const get = (cells: string[], key: string) => (mapping[key] >= 0 ? (cells[mapping[key]] ?? "").trim() : "");

  return rows.map((cells, i) => {
    const line = i + 2; // +1 for the header, +1 for 1-based lines
    const problems: string[] = [];
    const notes: string[] = [];
    const id = get(cells, "id");

    // Type / subtype
    let typeId = fallback.typeId;
    let subtypeId = fallback.subtypeId;
    const subName = get(cells, "subtype");
    if (subName) {
      const found = findSubtype(db.taxonomy, get(cells, "type"), subName);
      if (found) {
        typeId = found.type.id;
        subtypeId = found.sub.id;
      } else problems.push(`Unknown subtype "${subName}" (add it on Sheet Templates first)`);
    }

    // Interval
    const intervalText = get(cells, "intervalMonths");
    // Interval belongs to the asset; a blank cell means 12 months (shown in the preview to check).
    const interval = intervalText ? Number.parseInt(intervalText, 10) : 12;
    if (intervalText && !/^\d+$/.test(intervalText)) problems.push(`Interval "${intervalText}" isn't a whole number of months`);

    // Dates
    const lastText = get(cells, "lastCal");
    const lastCal = lastText ? parseFlexibleDate(lastText) : "";
    if (lastText && !lastCal) problems.push(`Can't read last-calibrated date "${lastText}"`);
    const dueText = get(cells, "dueDate");
    const dueDate = dueText ? parseFlexibleDate(dueText) : todayLocal();
    if (dueText && !dueDate) problems.push(`Can't read due date "${dueText}"`);
    if (!dueText) notes.push("No due date: due today");

    const styleText = get(cells, "dueDateStyle");
    const styles: DueDateStyle[] = ["Exact day", "End of week", "End of month"];
    const style = styles.find((s) => norm(s) === norm(styleText));
    if (styleText && !style) problems.push(`Unknown due-date style "${styleText}"`);

    // Contractor
    const contractorName = get(cells, "contractor");
    const contractor = contractorName
      ? db.contractors.find((c) => norm(c.name) === norm(contractorName))
      : undefined;
    if (contractorName && !contractor) problems.push(`Unknown contractor "${contractorName}" (add it first)`);

    // Same rules as the form
    const resolutionValue = get(cells, "resolution");
    const resolutionUnit = get(cells, "resolutionUnit");
    const ruleErrors = validateAsset(
      { id, name: get(cells, "name"), model: get(cells, "model"), intervalMonths: interval, resolutionValue, resolutionUnit },
      existingIds
    );
    problems.push(...Object.values(ruleErrors));
    if (id) {
      const prev = seenInFile.get(id.toLowerCase());
      if (prev) problems.push(`Asset ID ${id} is also on line ${prev}`);
      else seenInFile.set(id.toLowerCase(), line);
    }

    // New list entries are fine; say so.
    const dept = get(cells, "department");
    if (dept && !db.departments.some((d) => norm(d.name) === norm(dept))) notes.push(`New department "${dept}"`);
    const owner = get(cells, "owner");
    if (owner && !db.people.some((p) => norm(p.name) === norm(owner))) notes.push(`New person "${owner}"`);

    const isStd = ["yes", "y", "true", "1", "x"].includes(norm(get(cells, "isStandard")));
    // Make and model that look like a typo of known ones: a note, since a near name can be real.
    const mk = get(cells, "manufacturer");
    const md = get(cells, "model");
    const mkLike = similarTo(mk, makes);
    if (mkLike.length) notes.push(`Manufacturer "${mk}" looks like ${mkLike.map((x) => `"${x}"`).join(" or ")}`);
    const pool = knownModels(db, mkLike[0] ?? mk);
    const mdLike = similarTo(md, pool.length ? pool : allModels);
    if (mdLike.length) notes.push(`Model "${md}" looks like ${mdLike.map((x) => `"${x}"`).join(" or ")}`);

    if (problems.length > 0) return { line, state: "Needs fix", problems, notes, cells };

    const row: ImportRow = {
      asset: {
        id,
        name: get(cells, "name"),
        manufacturer: get(cells, "manufacturer") || "Generic",
        model: get(cells, "model"),
        serial: get(cells, "serial") || "N/A",
        typeId,
        subtypeId,
        lifecycle: "Active",
        calRequirement: "Calibration required",
        isStandard: isStd,
        resolution: resolutionValue ? { value: Number(resolutionValue), unit: resolutionUnit } : undefined,
        calibrationProvider: contractor ? "External" : "Internal",
        assignedContractorId: contractor?.id,
        custody: "In house",
        accreditationsRequired: [],
        intervalMonths: interval,
        dueDateStyle: style,
        lastCal: lastCal || "",
        dueDate: dueDate || todayLocal(),
        rfidTag: get(cells, "rfidTag") || undefined,
        legacyId: get(cells, "legacyId") || undefined,
      },
      departmentName: dept,
      ownerName: owner,
      locationText: get(cells, "location"),
    };
    return { line, state: "Ready", problems, notes, row, cells };
  });
}

/** Export rows in the import's column order (so the file can come back in). */
export function exportRows(assets: AssetView[], db: DbState): { header: string[]; rows: string[][] } {
  const header = IMPORT_FIELDS.map((f) => f.label).concat(["Status", "Lifecycle"]);
  const rows = assets.map((a) => [
    a.id,
    a.name,
    a.manufacturer,
    a.model,
    a.serial,
    a.typeName,
    a.subtypeName,
    a.department,
    a.toolOwner,
    a.location,
    String(a.intervalMonths),
    a.lastCal,
    a.dueDate,
    a.dueDateStyle ?? "",
    a.resolution ? String(a.resolution.value) : "",
    a.resolution?.unit ?? "",
    a.isStandard ? "Yes" : "No",
    a.calibrationProvider === "External"
      ? db.contractors.find((c) => c.id === a.assignedContractorId)?.name ?? ""
      : "",
    a.rfidTag ?? "",
    a.legacyId ?? "",
    a.status,
    a.lifecycle,
  ]);
  return { header, rows };
}
