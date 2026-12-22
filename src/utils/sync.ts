/**
 * Moving data between Calibration Suite and another database (a GAGEtrak database, a company SQL
 * database): the mapping engine.
 *
 * A feed maps their columns to our fields. A run reads their rows, puts both sides' values into
 * the same plain form (dates as YYYY-MM-DD, intervals in months, names for lists…) and compares
 * them with what both sides held after the last run (the sync links). From that it plans, item by
 * item and field by field, what to change here and what to write there; a person looks at the plan
 * before anything is applied (src/data/sync.ts applies it).
 *
 * Nothing here touches either database.
 */
import type { CalendarEvent, CalibrationAsset, CalibrationRecord, Department, FieldMapping, Location, Person, LifecycleStatus, SyncEntity, SyncFeed, SyncLink, SyncTransform } from "../types/metrology";
import type { DbState } from "../data/store";
import { locationLabel } from "../data/views";

// ---------------------------------------------------------------------------------------------
// Our fields
// ---------------------------------------------------------------------------------------------

export type LookupKind = "type" | "location" | "department" | "person";

export interface SyncFieldDef {
  field: string;
  label: string;
  transform: SyncTransform;
  lookup?: LookupKind;
  /** Can be used to match the same item on both sides. */
  canBeKey?: boolean;
  /** Ours can't be changed from outside (only written out). */
  readOnly?: boolean;
}

export const SYNC_FIELDS: Record<SyncEntity, SyncFieldDef[]> = {
  assets: [
    { field: "id", label: "Asset ID", transform: "text", canBeKey: true },
    { field: "legacyId", label: "Legacy ID", transform: "text", canBeKey: true },
    { field: "serial", label: "Serial number", transform: "text", canBeKey: true },
    { field: "rfidTag", label: "RFID / barcode tag", transform: "text", canBeKey: true },
    { field: "name", label: "Description", transform: "text" },
    { field: "manufacturer", label: "Manufacturer", transform: "text" },
    { field: "model", label: "Model", transform: "text" },
    { field: "typeId", label: "Discipline", transform: "lookup", lookup: "type" },
    { field: "locationId", label: "Location", transform: "lookup", lookup: "location" },
    { field: "departmentId", label: "Department", transform: "lookup", lookup: "department" },
    { field: "ownerPersonId", label: "Custodian / owner", transform: "lookup", lookup: "person" },
    { field: "lifecycle", label: "Status", transform: "status" },
    { field: "intervalMonths", label: "Calibration interval", transform: "interval" },
    { field: "lastCal", label: "Last calibration date", transform: "date" },
    { field: "dueDate", label: "Next due date", transform: "date" },
    { field: "calibrationProvider", label: "Calibrated in house or outside", transform: "text" },
    { field: "estimatedCostCents", label: "Outside calibration price", transform: "money" },
    { field: "isStandard", label: "Is a standard", transform: "bool" },
    { field: "lastResult", label: "Last result", transform: "text", readOnly: true },
  ],
  records: [
    { field: "certNumber", label: "Certificate number", transform: "text", canBeKey: true, readOnly: true },
    { field: "recordId", label: "Record ID", transform: "text", canBeKey: true, readOnly: true },
    { field: "assetId", label: "Asset ID", transform: "text", readOnly: true },
    { field: "serial", label: "Serial number", transform: "text", readOnly: true },
    { field: "assetName", label: "Description", transform: "text", readOnly: true },
    { field: "date", label: "Calibration date", transform: "date", readOnly: true },
    { field: "nextDueDate", label: "Next due date", transform: "date", readOnly: true },
    { field: "overallStatus", label: "Result", transform: "text", readOnly: true },
    { field: "asFoundStatus", label: "As found", transform: "text", readOnly: true },
    { field: "technician", label: "Technician", transform: "text", readOnly: true },
    { field: "standardUsed", label: "Standards used", transform: "text", readOnly: true },
    { field: "tempC", label: "Temperature (°C)", transform: "number", readOnly: true },
    { field: "humidityPct", label: "Humidity (%)", transform: "number", readOnly: true },
  ],
  people: [
    { field: "employeeNo", label: "Employee number", transform: "text", canBeKey: true },
    { field: "email", label: "Email", transform: "text", canBeKey: true },
    { field: "name", label: "Name", transform: "text", canBeKey: true },
    { field: "departmentId", label: "Department", transform: "lookup", lookup: "department" },
    { field: "active", label: "Still works here", transform: "bool" },
  ],
  departments: [
    { field: "code", label: "Department code", transform: "text", canBeKey: true },
    { field: "name", label: "Name", transform: "text", canBeKey: true },
    { field: "email", label: "Email for due notices", transform: "text" },
    { field: "headPersonId", label: "Head of department", transform: "lookup", lookup: "person" },
    { field: "active", label: "In use", transform: "bool" },
  ],
  locations: [
    { field: "path", label: "Location (Building / Room / Shelf)", transform: "text", canBeKey: true },
    { field: "active", label: "In use", transform: "bool" },
  ],
  events: [
    { field: "externalId", label: "Event ID", transform: "text", canBeKey: true },
    { field: "title", label: "Title", transform: "text" },
    { field: "start", label: "Start date", transform: "date" },
    { field: "end", label: "End date", transform: "date" },
    { field: "closed", label: "Plant closed", transform: "bool" },
    { field: "note", label: "Note", transform: "text" },
  ],
};

/** What each kind of feed carries, as shown to people. */
export const ENTITY_LABELS: Record<SyncEntity, string> = {
  assets: "Assets",
  records: "Calibration results",
  people: "Employees",
  departments: "Departments",
  locations: "Locations",
  events: "Calendar events",
};

/** Feeds that only send: everything else can bring changes in. */
export const sendsOnly = (entity: SyncEntity) => entity === "records";

export const fieldDef = (entity: SyncEntity, field: string) => SYNC_FIELDS[entity].find((f) => f.field === field);

// ---------------------------------------------------------------------------------------------
// Suggested mappings: GAGEtrak's usual column names, and anything named like our fields
// ---------------------------------------------------------------------------------------------

/**
 * Column names we expect for each field (GAGEtrak's own wording first). Matching ignores case,
 * spaces, underscores and dashes, so "Gage_ID", "GageID" and "Gage ID" all match.
 * GAGEtrak versions and set-ups differ: these are suggestions to check, not a fixed schema.
 */
const NAME_HINTS: Record<string, string[]> = {
  id: ["Gage ID", "GageID", "Gage No", "Gage Number", "Asset ID", "Asset No", "Instrument ID", "Tool ID"],
  legacyId: ["Legacy ID", "Old ID", "Old Gage ID"],
  serial: ["Gage SN", "Serial Number", "Serial No", "Serial", "SN", "S/N"],
  rfidTag: ["Barcode", "Bar Code", "RFID", "Tag"],
  name: ["Gage Description", "Description", "Gage Desc", "Gage Name", "Name"],
  manufacturer: ["Manufacturer", "Mfg", "Mfr", "Make", "Gage Manufacturer"],
  model: ["Model No", "Model Number", "Model", "Model #"],
  typeId: ["Gage Type", "Type", "Instrument Type", "Category"],
  locationId: ["Gage Location", "Location", "Current Location", "Storage Location"],
  departmentId: ["Department", "Dept", "Gage Department"],
  ownerPersonId: ["Custodian", "Gage Custodian", "Assigned To", "Owner", "Employee", "Issued To"],
  lifecycle: ["Gage Status", "Status", "Current Status"],
  intervalMonths: ["Cal Freq", "Calibration Frequency", "Cal Frequency", "Cal Interval", "Calibration Interval", "Frequency", "Interval"],
  lastCal: ["Last Cal Date", "Last Calibration Date", "Last Cal", "Cal Date", "Last Calibrated"],
  dueDate: ["Next Due Date", "Next Cal Date", "Next Due", "Due Date", "Cal Due Date", "Next Calibration Date"],
  calibrationProvider: ["Cal Source", "Calibration Source", "Calibrated By", "Internal External"],
  estimatedCostCents: ["Cal Cost", "Calibration Cost", "Cost", "Price"],
  isStandard: ["Is Standard", "Standard", "Master"],
  certNumber: ["Cert No", "Certificate Number", "Certificate No", "Cert Number", "Cert"],
  recordId: ["Record ID", "Calibration ID", "Cal ID"],
  assetId: ["Gage ID", "GageID", "Asset ID"],
  date: ["Cal Date", "Calibration Date", "Date Calibrated", "Date"],
  nextDueDate: ["Next Due Date", "Next Due", "Due Date"],
  overallStatus: ["Result", "Cal Result", "Calibration Result", "Pass Fail", "Status"],
  asFoundStatus: ["As Found", "As Found Condition", "As Found Status"],
  technician: ["Technician", "Calibrated By", "Tech", "Performed By"],
  standardUsed: ["Standards Used", "Standard Used", "Masters Used"],
  tempC: ["Temperature", "Temp"],
  humidityPct: ["Humidity", "RH"],
  employeeNo: ["Employee ID", "Employee No", "Employee Number", "Emp ID", "Emp No", "Badge", "Badge Number", "Clock Number"],
  email: ["Email", "E-mail", "Email Address", "Mail"],
  code: ["Dept Code", "Department Code", "Cost Center", "Code"],
  headPersonId: ["Manager", "Department Head", "Supervisor", "Head"],
  path: ["Location", "Location Path", "Full Location", "Place"],
  active: ["Active", "Is Active", "Status", "Employed", "In Use"],
  externalId: ["Event ID", "UID", "ID"],
  title: ["Title", "Summary", "Event", "Subject", "Description"],
  start: ["Start", "Start Date", "From", "Date", "Begin"],
  end: ["End", "End Date", "To", "Until"],
  closed: ["Closed", "Plant Closed", "Shutdown", "Holiday", "Day Off"],
  note: ["Note", "Notes", "Comment", "Details"],
};
const UNIT_HINTS = ["Freq Units", "Cal Freq Units", "Frequency Units", "Interval Units", "Freq Unit", "Units", "Frequency Type", "Cal Freq Type"];

const squash = (s: string) => s.toLowerCase().replace(/[\s_\-#/]+/g, "");

/** Our fields tried as the key, best first. */
export const KEY_ORDER: Record<SyncEntity, string[]> = {
  assets: ["id", "serial", "legacyId"],
  records: ["certNumber", "recordId"],
  people: ["employeeNo", "email", "name"],
  departments: ["code", "name"],
  locations: ["path"],
  events: ["externalId", "title"],
};

/** Their column that best fits each of our fields, from their column list. */
export function suggestMappings(entity: SyncEntity, columns: string[]): { mappings: FieldMapping[]; keyColumn?: string; keyField?: string } {
  const byName = new Map(columns.map((c) => [squash(c), c]));
  const used = new Set<string>();
  const find = (hints: string[]) => {
    for (const h of hints) {
      const c = byName.get(squash(h));
      if (c && !used.has(c)) return c;
    }
    return undefined;
  };
  const mappings: FieldMapping[] = [];
  for (const f of SYNC_FIELDS[entity]) {
    const col = find([...(NAME_HINTS[f.field] ?? []), f.label, f.field]);
    if (!col) continue;
    used.add(col);
    const m: FieldMapping = { column: col, field: f.field, transform: f.transform };
    if (f.transform === "interval") {
      const unit = find(UNIT_HINTS);
      if (unit) {
        m.unitColumn = unit;
        used.add(unit);
      }
    }
    mappings.push(m);
  }
  // The key: their gauge/certificate ID column, matched to our ID.
  const keyOrder = KEY_ORDER[entity];
  const key = keyOrder.map((f) => mappings.find((m) => m.field === f)).find(Boolean);
  return { mappings: mappings.filter((m) => m !== key), keyColumn: key?.column, keyField: key?.field };
}

// ---------------------------------------------------------------------------------------------
// Values in one plain form
// ---------------------------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");

/** A date in any of the usual forms (ISO, US m/d/y, yyyymmdd, Excel day number) as YYYY-MM-DD. */
export function normDate(raw: unknown): string | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  if (typeof raw === "number") {
    if (raw > 20000 && raw < 90000) {
      // Excel day number (1900 system).
      const d = new Date(Date.UTC(1899, 11, 30) + raw * 864e5);
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    }
    raw = String(raw);
  }
  const s = String(raw).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    if (+m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) return `${y}-${pad(+m[1])}-${pad(+m[2])}`;
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  return undefined;
}

const normNumber = (raw: unknown): string | undefined => {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? String(Number(n.toFixed(6))) : undefined;
};

/** An interval with its unit word as whole months (at least 1). */
export function toMonths(value: unknown, unit: unknown): number | undefined {
  const n = Number(normNumber(value));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const u = String(unit ?? "months").trim().toLowerCase();
  const months = u.startsWith("d") ? n / 30.4375 : u.startsWith("w") ? (n * 7) / 30.4375 : u.startsWith("y") ? n * 12 : n;
  return Math.max(1, Math.round(months));
}

/** Their status words, as our lifecycle. A feed's own map is checked first. */
export function statusFromTheirs(raw: unknown, feedMap?: Record<string, string>): LifecycleStatus | undefined {
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  const own = Object.entries(feedMap ?? {}).find(([k]) => k.trim().toLowerCase() === s.toLowerCase());
  if (own) return own[1] as LifecycleStatus;
  const w = s.toLowerCase();
  if (/(lost|missing)/.test(w)) return "Lost";
  if (/(retir|scrap|dispos|obsolete|destroy)/.test(w)) return "Retired";
  if (/(storage|spare|stock|shelf)/.test(w)) return "In Storage";
  if (/(out of service|damag|repair|broken|hold|quarantine|reject)/.test(w)) return "Out of Service";
  if (/(inactive|not in use|unused)/.test(w)) return "Inactive";
  if (/(active|in service|in use|issued|available|out for cal|calibration|current)/.test(w)) return "Active";
  return undefined;
}

const normBool = (raw: unknown): string | undefined => {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const s = String(raw).trim().toLowerCase();
  if (["1", "true", "yes", "y", "t", "-1"].includes(s)) return "true";
  if (["0", "false", "no", "n", "f"].includes(s)) return "false";
  return undefined;
};

/** Plain text for comparing: trimmed, blank as undefined. */
const normText = (raw: unknown): string | undefined => {
  if (raw === null || raw === undefined) return undefined;
  const s = String(raw).trim();
  return s ? s : undefined;
};

/** Values compare equal: lists and words ignore case and spacing. */
export function sameValue(transform: SyncTransform, a: string | undefined, b: string | undefined): boolean {
  if ((a ?? "") === (b ?? "")) return true;
  if (a === undefined || b === undefined) return false;
  if (transform === "number" || transform === "money" || transform === "interval") return Number(a) === Number(b);
  return a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
}

// ---------------------------------------------------------------------------------------------
// Reading their row and our item into the same form
// ---------------------------------------------------------------------------------------------

/** Their column value (case-insensitive column name). */
function col(row: Record<string, unknown>, name: string | undefined): unknown {
  if (!name) return undefined;
  if (name in row) return row[name];
  const k = Object.keys(row).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? row[k] : undefined;
}

/** Their value for one mapping, in plain form. */
export function theirValue(m: FieldMapping, row: Record<string, unknown>, feed: Pick<SyncFeed, "statusMap">): string | undefined {
  const raw = col(row, m.column);
  switch (m.transform) {
    case "date":
      return normDate(raw);
    case "number":
      return normNumber(raw);
    case "money": {
      const n = normNumber(raw);
      return n === undefined ? undefined : String(Math.round(Number(n) * 100));
    }
    case "interval": {
      const months = toMonths(raw, m.unitColumn ? col(row, m.unitColumn) : "months");
      return months === undefined ? undefined : String(months);
    }
    case "status":
      return statusFromTheirs(raw, feed.statusMap);
    case "bool":
      return normBool(raw);
    default:
      return normText(raw);
  }
}

/** The name we'd show (and send) for one of our list entries; `field` holds its ID. */
function lookupName(db: DbState, kind: LookupKind, item: SyncItem, field: string): string | undefined {
  const id = (item as unknown as Record<string, unknown>)[field] as string | undefined;
  switch (kind) {
    case "type": {
      const a = item as CalibrationAsset;
      const t = db.taxonomy.find((x) => x.id === a.typeId);
      const sub = t?.subtypes.find((s) => s.id === a.subtypeId);
      return sub?.name ?? t?.name;
    }
    case "location":
      return locationLabel(db.locations, id) || undefined;
    case "department":
      return db.departments.find((d) => d.id === id)?.name;
    case "person":
      return db.people.find((p) => p.id === id)?.name;
  }
}

/** One of our items of any kind a feed carries. */
export type SyncItem = CalibrationAsset | CalibrationRecord | Person | Department | Location | CalendarEvent;

/** Our value for one field, in plain form. */
export function ourValue(db: DbState, entity: SyncEntity, item: SyncItem, field: string): string | undefined {
  const def = fieldDef(entity, field);
  if (def?.lookup) return lookupName(db, def.lookup, item, field);
  if (entity === "locations" && field === "path") return locationLabel(db.locations, (item as Location).id) || undefined;
  const raw = (item as unknown as Record<string, unknown>)[field];
  switch (def?.transform) {
    case "date":
      return normDate(raw);
    case "number":
    case "money":
    case "interval":
      return normNumber(raw);
    case "bool":
      return raw === undefined || raw === null ? undefined : raw ? "true" : "false";
    default:
      return normText(raw);
  }
}

/** Our plain value as what goes into their column(s). */
export function toTheirs(m: FieldMapping, value: string | undefined): Record<string, unknown> {
  if (value === undefined) return { [m.column]: null };
  switch (m.transform) {
    case "number":
      return { [m.column]: Number(value) };
    case "money":
      return { [m.column]: Number(value) / 100 };
    case "interval":
      return m.unitColumn ? { [m.column]: Number(value), [m.unitColumn]: "Months" } : { [m.column]: Number(value) };
    case "bool":
      return { [m.column]: value === "true" };
    default:
      return { [m.column]: value };
  }
}

/** A key as compared: trimmed, case ignored. */
export const normKey = (k: unknown) => String(k ?? "").trim().toLowerCase();

// ---------------------------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------------------------

export interface PlannedChange {
  field: string;
  label: string;
  ours?: string;
  theirs?: string;
  /** Which value is kept: "theirs" changes ours here; "ours" writes theirs. Undefined = a conflict left alone. */
  winner?: "ours" | "theirs";
}

export type PlanKind = "add-here" | "add-there" | "update" | "conflict" | "same" | "only-there" | "only-here";

export interface PlanItem {
  /** Their key as they hold it (or ours, for items only we have). */
  key: string;
  ourId?: string;
  kind: PlanKind;
  changes: PlannedChange[];
  /** Their whole row (to create our item from). */
  row?: Record<string, unknown>;
  note?: string;
}

export interface Plan {
  items: PlanItem[];
  counts: Record<PlanKind, number>;
  /** Their rows that had no key. */
  noKey: number;
  /** Keys found twice on their side (only the first is used). */
  duplicateKeys: string[];
}

/** What we have of this entity, for matching. */
export function ourItems(db: DbState, entity: SyncEntity): SyncItem[] {
  switch (entity) {
    case "assets":
      return db.assets;
    case "records":
      return db.records.filter((r) => r.active !== false);
    case "people":
      return db.people;
    case "departments":
      return db.departments;
    case "locations":
      return db.locations;
    case "events":
      return db.calendarEvents;
  }
}
export const idOf = (entity: SyncEntity, x: SyncItem) => (entity === "records" ? (x as CalibrationRecord).recordId : (x as { id: string }).id);

/**
 * Compares their rows with ours and decides, field by field, what to change where.
 *
 * - A field only one side changed since the last run goes the other way.
 * - Both changed it (or there's no last run to tell): the feed's conflict rule decides; "skip"
 *   leaves it for a person.
 * - A blank never overwrites a filled value, either way.
 * - Fields marked read-only on our side (results, last result) only ever go out.
 */
export function buildPlan(db: DbState, feed: SyncFeed, theirRows: Record<string, unknown>[], links: SyncLink[]): Plan {
  const entity = feed.entity;
  const canIn = feed.direction !== "out" && !sendsOnly(entity);
  const canOut = feed.direction !== "in";
  const theirs = new Map<string, Record<string, unknown>>();
  const duplicateKeys: string[] = [];
  let noKey = 0;
  for (const row of theirRows) {
    const k = normKey(col(row, feed.keyColumn));
    if (!k) {
      noKey++;
      continue;
    }
    if (theirs.has(k)) duplicateKeys.push(String(col(row, feed.keyColumn)));
    else theirs.set(k, row);
  }
  const ours = new Map<string, SyncItem>();
  for (const item of ourItems(db, entity)) {
    const k = normKey(ourValue(db, entity, item, feed.keyField));
    if (k && !ours.has(k)) ours.set(k, item);
  }
  const linkByKey = new Map(links.filter((l) => l.feedId === feed.id).map((l) => [normKey(l.key), l]));
  const fields = feed.mappings.filter((m) => m.field !== feed.keyField);
  const items: PlanItem[] = [];

  for (const [k, row] of theirs) {
    const item = ours.get(k);
    const key = String(col(row, feed.keyColumn)).trim();
    if (!item) {
      if (canIn && feed.addNew) {
        const changes = fields
          .filter((m) => m.only !== "out" && !fieldDef(entity, m.field)?.readOnly)
          .map((m) => ({ field: m.field, label: fieldDef(entity, m.field)?.label ?? m.field, theirs: theirValue(m, row, feed), winner: "theirs" as const }))
          .filter((c) => c.theirs !== undefined);
        items.push({ key, kind: "add-here", changes, row });
      } else items.push({ key, kind: "only-there", changes: [], row, note: canIn ? "Adding new items here is off" : "This feed only sends" });
      continue;
    }
    const link = linkByKey.get(k);
    const changes: PlannedChange[] = [];
    for (const m of fields) {
      const def = fieldDef(entity, m.field);
      const o = ourValue(db, entity, item, m.field);
      const t = m.only === "out" ? undefined : theirValue(m, row, feed);
      if (sameValue(m.transform, o, t)) continue;
      const label = def?.label ?? m.field;
      const mayIn = canIn && m.only !== "out" && !def?.readOnly && t !== undefined;
      const mayOut = canOut && m.only !== "in" && o !== undefined;
      let winner: "ours" | "theirs" | undefined;
      if (mayIn && !mayOut) winner = "theirs";
      else if (mayOut && !mayIn) winner = "ours";
      else if (mayIn && mayOut) {
        const last = link?.values[m.field];
        const theyChanged = last === undefined || !sameValue(m.transform, t, last);
        const weChanged = last === undefined || !sameValue(m.transform, o, last);
        if (theyChanged && !weChanged) winner = "theirs";
        else if (weChanged && !theyChanged) winner = "ours";
        else winner = feed.conflict === "skip" ? undefined : feed.conflict;
      } else continue; // nothing may move (e.g. their blank vs our blank-only-in)
      changes.push({ field: m.field, label, ours: o, theirs: t, winner });
    }
    const ourId = idOf(entity, item);
    if (!changes.length) items.push({ key, ourId, kind: "same", changes });
    else items.push({ key, ourId, kind: changes.some((c) => !c.winner) ? "conflict" : "update", changes, row });
  }

  for (const [k, item] of ours) {
    if (theirs.has(k)) continue;
    const ourId = idOf(entity, item);
    const key = ourValue(db, entity, item, feed.keyField) ?? ourId;
    if (canOut && feed.addThere) {
      const changes = fields
        .filter((m) => m.only !== "in")
        .map((m) => ({ field: m.field, label: fieldDef(entity, m.field)?.label ?? m.field, ours: ourValue(db, entity, item, m.field), winner: "ours" as const }))
        .filter((c) => c.ours !== undefined);
      items.push({ key, ourId, kind: "add-there", changes });
    } else items.push({ key, ourId, kind: "only-here", changes: [], note: canOut ? "Adding new rows there is off" : "This feed only reads" });
  }

  const counts = { "add-here": 0, "add-there": 0, update: 0, conflict: 0, same: 0, "only-there": 0, "only-here": 0 } as Record<PlanKind, number>;
  for (const i of items) counts[i.kind]++;
  return { items, counts, noKey, duplicateKeys };
}

/** Their rows to write for the planned items: the key plus every field going their way. */
export function rowsForThem(feed: SyncFeed, items: PlanItem[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const i of items) {
    const going = i.changes.filter((c) => c.winner === "ours");
    if (!going.length && i.kind !== "add-there") continue;
    const row: Record<string, unknown> = { [feed.keyColumn]: i.key };
    for (const c of going) {
      const m = feed.mappings.find((x) => x.field === c.field);
      if (m) Object.assign(row, toTheirs(m, c.ours));
    }
    out.push(row);
  }
  return out;
}

