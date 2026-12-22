/**
 * Calendar planning (H4): which items to calibrate on which day.
 *
 * Nothing here changes data. "Suggest a plan" builds two or three alternative plans; the day helper
 * suggests what to pull in, what can wait, the order to work in, and warns about standards. A plan
 * only becomes real when a day is accepted and its work order is made.
 *
 * Grouping, in plain words:
 *  1. Take every in-house item due in the next N weeks, plus anything overdue, that isn't already on
 *     an open work order.
 *  2. Group them (by item type, or by the sheet they'd be run on).
 *  3. Split a group so no item is done more than "earliest before due" days early, and no day holds
 *     more than the day limit.
 *  4. Put each part on the latest work day on or before its earliest due date (never before today),
 *     so nothing goes overdue waiting for its group. A full day pushes it earlier, then later.
 *  5. Outside-cal items are grouped by contractor instead, so one shipment covers them.
 */
import { needsOf, standardsForNeed, stdsOfPoint } from "./standards";
import { AssetView, AppSettings, CalendarEvent, WorkOrder, WorkOrderLine } from "../types/metrology";
import { DbState } from "../data/store";
import { templateMatchScore } from "../data/views";
import { standardBlockReason } from "./status";
import { formatLocalDate, parseLocalDate } from "./dates";

export interface PlanItem {
  assetId: string;
  name: string;
  /** Due date, or "" when it has none (treated as due now). */
  dueDate: string;
  /** The date work is needed by: the due date, or today when overdue / no date. */
  needBy: string;
  overdue: boolean;
  typeKey: string;
  typeLabel: string;
  templateKey: string;
  templateLabel: string;
  /** Bench minutes for one unit, from its sheet (undefined when the sheet doesn't say). */
  minutes?: number;
  /** Standards it's likely to need: the sheet's recommended one and those used last time. */
  standards: string[];
  external: boolean;
  contractorId?: string;
  contractorName?: string;
}

export interface PlanGroup {
  label: string;
  assetIds: string[];
}

export interface PlanDay {
  date: string;
  groups: PlanGroup[];
}

export interface PlanShipment {
  contractorId: string;
  label: string;
  /** Ship by: the earliest due date less the contractor turnaround, not before today. */
  date: string;
  assetIds: string[];
}

export interface Plan {
  id: "type" | "template" | "fewest";
  name: string;
  description: string;
  days: PlanDay[];
  shipments: PlanShipment[];
}

export interface PlanOptions {
  today: string;
  weeks: number;
  dayLimit: number;
  /** Bench minutes in a day; 0 = no time limit. */
  dayMinutes: number;
  maxEarlyDays: number;
  workDays: number[];
  unavailableDays: string[];
  /** Days a contractor typically keeps an item. */
  turnaroundDays: number;
}

/** Every day a closed plant-calendar event covers (start to end), as YYYY-MM-DD. */
export function closedDays(events: Pick<CalendarEvent, "start" | "end" | "closed" | "active">[] = []): string[] {
  const out: string[] = [];
  for (const e of events) {
    if (!e.closed || e.active === false || !e.start) continue;
    const last = e.end && e.end >= e.start ? e.end : e.start;
    for (let d = e.start, n = 0; d <= last && n < 370; d = addDays(d, 1), n++) out.push(d);
  }
  return out;
}

export function planOptions(s: AppSettings, today: string, events?: CalendarEvent[]): PlanOptions {
  return {
    today,
    weeks: s.planWeeksAhead,
    dayLimit: Math.max(1, s.dayLimitItems),
    dayMinutes: Math.max(0, Math.round((s.dayHours ?? 0) * 60)),
    maxEarlyDays: Math.max(0, s.maxEarlyDays),
    workDays: s.workDays,
    unavailableDays: [...new Set([...s.unavailableDays, ...closedDays(events)])].sort(),
    turnaroundDays: s.contractorReturnDays,
  };
}

// ----------------------------------------------------------------------------------------------
// Dates
// ----------------------------------------------------------------------------------------------

export function addDays(date: string, n: number): string {
  const d = parseLocalDate(date)!;
  d.setDate(d.getDate() + n);
  return formatLocalDate(d);
}

export function dayOfWeek(date: string): number {
  return parseLocalDate(date)!.getDay();
}

export function isWorkDay(date: string, o: Pick<PlanOptions, "workDays" | "unavailableDays">): boolean {
  return o.workDays.includes(dayOfWeek(date)) && !o.unavailableDays.includes(date);
}

const diff = (from: string, to: string) => Math.round((parseLocalDate(to)!.getTime() - parseLocalDate(from)!.getTime()) / 86400000);

// ----------------------------------------------------------------------------------------------
// What's open and what's due
// ----------------------------------------------------------------------------------------------

// ----------------------------------------------------------------------------------------------
// Work orders over several days: each line has its own day
// ----------------------------------------------------------------------------------------------

/** The day a work-order line is planned for. */
export const lineDate = (w: Pick<WorkOrder, "plannedDate">, l: Pick<WorkOrderLine, "plannedDate">) => l.plannedDate ?? w.plannedDate;
/** The days a work order's lines fall on, sorted. */
export const woDays = (w: Pick<WorkOrder, "plannedDate" | "lines">) => [...new Set(w.lines.map((l) => lineDate(w, l)))].sort();
/** Last day of a work order. */
export const woEnd = (w: Pick<WorkOrder, "plannedDate" | "endDate">) => w.endDate ?? w.plannedDate;
/** True when the work order runs over more than one day. */
export const isMultiDay = (w: Pick<WorkOrder, "plannedDate" | "endDate">) => woEnd(w) > w.plannedDate;
/** The lines planned for one day. */
export const linesOn = (w: Pick<WorkOrder, "plannedDate" | "lines">, date: string) => w.lines.filter((l) => lineDate(w, l) === date);
/** True when a work order has any part on this day (its span covers it). */
export const woCovers = (w: Pick<WorkOrder, "plannedDate" | "endDate">, date: string) => date >= w.plannedDate && date <= woEnd(w);

/**
 * Puts a work order's days in order: the start is its earliest line's day, the end its latest,
 * and lines on the start day carry no day of their own.
 */
export function normalizeWoDays<T extends Pick<WorkOrder, "plannedDate" | "endDate" | "lines">>(w: T): T {
  const dates = w.lines.map((l) => lineDate(w, l));
  if (!dates.length) return w;
  const start = dates.reduce((a, b) => (b < a ? b : a));
  const end = dates.reduce((a, b) => (b > a ? b : a));
  return {
    ...w,
    plannedDate: start,
    endDate: end > start ? end : undefined,
    lines: w.lines.map((l) => {
      const d = lineDate(w, l);
      const { plannedDate: _drop, ...rest } = l;
      void _drop;
      return d === start ? rest : { ...rest, plannedDate: d };
    }),
  };
}

/** Asset IDs on an open work order line (not done or skipped), with the day that line is planned for. */
export function plannedAssets(db: DbState): Map<string, { workOrderId: string; date: string }> {
  const out = new Map<string, { workOrderId: string; date: string }>();
  for (const w of db.workOrders) {
    if (!w.active || w.status === "Done" || w.status === "Cancelled") continue;
    for (const l of w.lines) if (!l.recordId && !l.skippedReason) out.set(l.assetId, { workOrderId: w.id, date: lineDate(w, l) });
  }
  return out;
}

/** Standards an asset is likely to need. */
export function likelyStandards(db: DbState, asset: Pick<AssetView, "id" | "manufacturer" | "model" | "subtypeId">): string[] {
  const set = new Set<string>();
  const t = bestTemplate(db, asset);
  // For each kind of standard the sheet needs: the one used last time if it fits, else the fitting
  // standard with the latest due date.
  const lastUsed = new Set(
    db.records
      .filter((r) => r.active && r.assetId === asset.id)
      .sort((a, b) => b.date.localeCompare(a.date))[0]
      ?.testPoints.flatMap((p) => stdsOfPoint(p))
      .filter(Boolean) ?? []
  );
  for (const n of needsOf(db, t)) {
    const fits = standardsForNeed(db.assets, n, asset.id);
    const pick = fits.find((f) => lastUsed.has(f.id)) ?? [...fits].sort((a, b) => b.dueDate.localeCompare(a.dueDate))[0];
    if (pick) set.add(pick.id);
  }
  const last = db.records
    .filter((r) => r.active && r.assetId === asset.id && !r.performedByContractorId)
    .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt))[0];
  last?.testPoints.forEach((p) => stdsOfPoint(p).forEach((id) => set.add(id)));
  return [...set];
}

function bestTemplate(db: DbState, asset: Pick<AssetView, "manufacturer" | "model" | "subtypeId">) {
  let best: (typeof db.templates)[number] | undefined;
  let score = 0;
  for (const t of db.templates) {
    if (!t.active) continue;
    const s = templateMatchScore(asset, t);
    if (s > score) {
      score = s;
      best = t;
    }
  }
  return best;
}

/** Whether an asset belongs in planning at all. */
export function needsPlanning(a: AssetView): boolean {
  // A sealed gauge only needs planning once its seal time runs out.
  return a.lifecycle === "Active" && a.calRequirement !== "No calibration required" && a.custody !== "At contractor" && a.status !== "Sealed";
}

export function toPlanItem(db: DbState, a: AssetView, today: string): PlanItem {
  const t = bestTemplate(db, a);
  const overdue = !a.dueDate || a.dueDate < today || a.status === "Overdue";
  return {
    assetId: a.id,
    name: a.name,
    dueDate: a.dueDate ?? "",
    needBy: overdue ? today : a.dueDate!,
    overdue,
    typeKey: a.subtypeId || a.typeId || "none",
    typeLabel: a.subtypeName || a.typeName || "Other",
    templateKey: t ? t.id : `none:${a.subtypeId}`,
    templateLabel: t ? t.name : `No sheet yet (${a.subtypeName || "other"})`,
    minutes: t?.minutesPerUnit,
    standards: likelyStandards(db, a),
    external: a.calibrationProvider === "External",
    contractorId: a.assignedContractorId,
    contractorName: a.contractorName,
  };
}

/** Everything due by the end of the plan window (or overdue) that isn't already planned. */
export function planCandidates(db: DbState, assets: AssetView[], o: PlanOptions): PlanItem[] {
  const end = addDays(o.today, o.weeks * 7);
  const planned = plannedAssets(db);
  return assets
    .filter((a) => needsPlanning(a) && !planned.has(a.id))
    .filter((a) => !a.dueDate || a.dueDate <= end || a.status === "Overdue" || a.status === "Calibrate Before Use")
    .map((a) => toPlanItem(db, a, o.today));
}

// ----------------------------------------------------------------------------------------------
// Placing groups on days
// ----------------------------------------------------------------------------------------------

/** Splits a group so no item is more than maxEarly days early and no part is over the day limit. */
export function splitGroup(items: PlanItem[], o: PlanOptions): PlanItem[][] {
  const sorted = [...items].sort((a, b) => a.needBy.localeCompare(b.needBy) || a.assetId.localeCompare(b.assetId));
  const parts: PlanItem[][] = [];
  let cur: PlanItem[] = [];
  for (const it of sorted) {
    const overTime = o.dayMinutes > 0 && minutesOf(cur) + (it.minutes ?? 0) > o.dayMinutes;
    if (cur.length && (diff(cur[0].needBy, it.needBy) > o.maxEarlyDays || cur.length >= o.dayLimit || overTime)) {
      parts.push(cur);
      cur = [];
    }
    cur.push(it);
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/** Total bench minutes of items (items without a time count as 0). */
export function minutesOf(items: Pick<PlanItem, "minutes">[]): number {
  return items.reduce((n, i) => n + (i.minutes ?? 0), 0);
}

interface DayLoad {
  groups: PlanGroup[];
  count: number;
  minutes: number;
}
type Load = Map<string, DayLoad>;
const countOn = (load: Load, d: string) => load.get(d)?.count ?? 0;
const minutesOn = (load: Load, d: string) => load.get(d)?.minutes ?? 0;

/**
 * The day for one part of a group: the latest work day from the earliest need-by date back to today
 * that fits, preferring an empty day when `ownDay`, or a day already in use when `shareFirst`.
 * If nothing fits before, the next work day after.
 */
function placePart(part: PlanItem[], load: Load, o: PlanOptions, mode: "own" | "share"): string {
  const needBy = part[0].needBy < o.today ? o.today : part[0].needBy;
  const latestDue = part[part.length - 1].needBy;
  const partMinutes = minutesOf(part);
  // An empty work day always takes a part, even one longer than the day.
  const fits = (d: string) =>
    isWorkDay(d, o) &&
    (countOn(load, d) === 0 ||
      (countOn(load, d) + part.length <= o.dayLimit && (o.dayMinutes === 0 || minutesOn(load, d) + partMinutes <= o.dayMinutes)));
  const notTooEarly = (d: string) => diff(d, latestDue) <= o.maxEarlyDays;
  const back: string[] = [];
  for (let d = needBy; d >= o.today; d = addDays(d, -1)) back.push(d);

  if (mode === "share") {
    const used = back.find((d) => load.has(d) && fits(d) && notTooEarly(d));
    if (used) return used;
  } else {
    const empty = back.find((d) => !load.has(d) && fits(d) && notTooEarly(d));
    if (empty) return empty;
  }
  const any = back.find((d) => fits(d) && notTooEarly(d)) ?? back.find(fits);
  if (any) return any;
  for (let d = addDays(needBy, 1), i = 0; i < 366; d = addDays(d, 1), i++) if (fits(d)) return d;
  return needBy;
}

function layOut(groups: { label: string; items: PlanItem[] }[], o: PlanOptions, mode: "own" | "share"): PlanDay[] {
  const parts = groups.flatMap((g) => splitGroup(g.items, o).map((items) => ({ label: g.label, items })));
  // Most urgent first, then biggest, so big batches get their days before small ones fill them.
  parts.sort((a, b) => a.items[0].needBy.localeCompare(b.items[0].needBy) || b.items.length - a.items.length);
  const load: Load = new Map();
  for (const p of parts) {
    const d = placePart(p.items, load, o, mode);
    const day = load.get(d) ?? { groups: [], count: 0, minutes: 0 };
    const same = day.groups.find((g) => g.label === p.label);
    if (same) same.assetIds.push(...p.items.map((i) => i.assetId));
    else day.groups.push({ label: p.label, assetIds: p.items.map((i) => i.assetId) });
    day.count += p.items.length;
    day.minutes += minutesOf(p.items);
    load.set(d, day);
  }
  return [...load.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, day]) => ({ date, groups: day.groups }));
}

function groupBy(items: PlanItem[], key: (i: PlanItem) => string, label: (i: PlanItem) => string) {
  const m = new Map<string, { label: string; items: PlanItem[] }>();
  for (const i of items) {
    const k = key(i);
    if (!m.has(k)) m.set(k, { label: label(i), items: [] });
    m.get(k)!.items.push(i);
  }
  return [...m.values()];
}

function shipments(items: PlanItem[], o: PlanOptions): PlanShipment[] {
  return groupBy(items, (i) => i.contractorId ?? "none", (i) => i.contractorName ?? "No contractor set")
    .map((g) => {
      const first = [...g.items].sort((a, b) => a.needBy.localeCompare(b.needBy))[0];
      let d = addDays(first.needBy, -o.turnaroundDays);
      if (d < o.today) d = o.today;
      while (!isWorkDay(d, o) && d > o.today) d = addDays(d, -1);
      return { contractorId: first.contractorId ?? "", label: g.label, date: d, assetIds: g.items.map((i) => i.assetId) };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

const groupingSignature = (groups: { items: PlanItem[] }[]) =>
  groups
    .map((g) => g.items.map((i) => i.assetId).sort().join(","))
    .sort()
    .join("|");

/**
 * Two or three alternative plans: by item type, by sheet (only when it groups differently), and
 * fewest days (type groups packed onto as few days as the limits allow).
 */
export function suggestPlans(items: PlanItem[], o: PlanOptions): Plan[] {
  const inHouse = items.filter((i) => !i.external);
  const ships = shipments(items.filter((i) => i.external), o);
  const byType = groupBy(inHouse, (i) => i.typeKey, (i) => i.typeLabel);
  const byTemplate = groupBy(inHouse, (i) => i.templateKey, (i) => i.templateLabel);

  const plans: Plan[] = [
    {
      id: "type",
      name: "By item type",
      description: "Each kind of item gets its own day, so like items are done together.",
      days: layOut(byType, o, "own"),
      shipments: ships,
    },
  ];
  if (groupingSignature(byTemplate) !== groupingSignature(byType)) {
    const biggestTemplate = Math.max(0, ...byTemplate.map((g) => g.items.length));
    const biggestType = Math.max(0, ...byType.map((g) => g.items.length));
    plans.push({
      id: "template",
      name: "By sheet",
      description:
        biggestTemplate > biggestType
          ? "Items run on the same sheet are done together: bigger batches with one setup."
          : "Items run on the same sheet are done together, so each setup is used once.",
      days: layOut(byTemplate, o, "own"),
      shipments: ships,
    });
  }
  plans.push({
    id: "fewest",
    name: "Fewest days",
    description: "Groups by item type, then packs them onto as few days as the day limit allows.",
    days: layOut(byType, o, "share"),
    shipments: ships,
  });
  return plans;
}

// ----------------------------------------------------------------------------------------------
// Day helper
// ----------------------------------------------------------------------------------------------

export interface PullInSuggestion {
  item: PlanItem;
  reason: string;
}

/** Other items due soon after the day that share its item type, sheet or standards. */
export function pullInSuggestions(day: string, dayItems: PlanItem[], pool: PlanItem[], o: PlanOptions): PullInSuggestion[] {
  const inDay = new Set(dayItems.map((i) => i.assetId));
  const types = new Set(dayItems.map((i) => i.typeKey));
  const sheets = new Set(dayItems.map((i) => i.templateKey));
  const stds = new Set(dayItems.flatMap((i) => i.standards));
  const latest = addDays(day, o.maxEarlyDays);
  const out: PullInSuggestion[] = [];
  for (const it of pool) {
    if (inDay.has(it.assetId) || it.external || it.needBy > latest) continue;
    const reason = sheets.has(it.templateKey)
      ? `same sheet: ${it.templateLabel}`
      : types.has(it.typeKey)
        ? `same type: ${it.typeLabel}`
        : it.standards.some((s) => stds.has(s))
          ? `same standard: ${it.standards.find((s) => stds.has(s))}`
          : "";
    if (reason) out.push({ item: it, reason });
  }
  return out.sort((a, b) => a.item.needBy.localeCompare(b.item.needBy));
}

/** Over the item or time limit: the items due latest, which can wait, until the day fits. */
export function trimSuggestions(dayItems: PlanItem[], limit: number, dayMinutes = 0): PlanItem[] {
  const latestFirst = [...dayItems].sort((a, b) => b.needBy.localeCompare(a.needBy) || b.assetId.localeCompare(a.assetId));
  const out: PlanItem[] = [];
  let count = dayItems.length;
  let mins = minutesOf(dayItems);
  for (const it of latestFirst) {
    if (count <= limit && (dayMinutes === 0 || mins <= dayMinutes)) break;
    if (count === 1) break; // never suggest emptying the day
    out.push(it);
    count--;
    mins -= it.minutes ?? 0;
  }
  return out;
}

/** Work order: same sheet together, then by standard, overdue and soonest due first within that. */
export function orderDay(dayItems: PlanItem[]): PlanItem[] {
  const firstSeen = new Map<string, string>();
  for (const i of [...dayItems].sort((a, b) => a.needBy.localeCompare(b.needBy))) if (!firstSeen.has(i.templateKey)) firstSeen.set(i.templateKey, i.needBy + i.templateKey);
  return [...dayItems].sort(
    (a, b) =>
      firstSeen.get(a.templateKey)!.localeCompare(firstSeen.get(b.templateKey)!) ||
      (a.standards[0] ?? "~").localeCompare(b.standards[0] ?? "~") ||
      a.needBy.localeCompare(b.needBy) ||
      a.assetId.localeCompare(b.assetId)
  );
}

export interface StandardWarning {
  standardId: string;
  name: string;
  problem: string;
  /** Items on the day that need it. */
  assetIds: string[];
}

/** Standards the day needs that won't be usable on it (G2). */
export function standardWarnings(day: string, dayItems: PlanItem[], assets: AssetView[]): StandardWarning[] {
  const need = new Map<string, string[]>();
  for (const i of dayItems) for (const s of i.standards) need.set(s, [...(need.get(s) ?? []), i.assetId]);
  const out: StandardWarning[] = [];
  for (const [id, assetIds] of need) {
    const s = assets.find((a) => a.id === id);
    if (!s) continue;
    let problem = standardBlockReason(s);
    if (!problem && s.dueDate && s.dueDate <= day) problem = `due ${s.dueDate}, on or before this day`;
    if (problem) out.push({ standardId: id, name: s.name, problem, assetIds });
  }
  return out;
}

// ----------------------------------------------------------------------------------------------
// Work order display
// ----------------------------------------------------------------------------------------------

/** Stored status, except a planned work order shows In progress once a run is started on one of its items. */
export function workOrderStatus(db: DbState, w: DbState["workOrders"][number]): DbState["workOrders"][number]["status"] {
  if (w.status !== "Planned") return w.status;
  const started = w.lines.some((l) => !l.recordId && !l.skippedReason && db.drafts.some((d) => d.active && d.assetId === l.assetId));
  return started ? "In progress" : "Planned";
}

export const WO_STATUS_TONE: Record<string, string> = {
  Planned: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  "In progress": "bg-amber-500/15 text-amber-300 border-amber-500/30",
  Done: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  Cancelled: "bg-zinc-700/30 text-zinc-400 border-zinc-600/40",
};

// ----------------------------------------------------------------------------------------------
// Time per unit
// ----------------------------------------------------------------------------------------------

/** "45 min", "2 h", "2 h 15 min". */
export function formatMinutes(m: number): string {
  const r = Math.round(m);
  if (r < 60) return `${r} min`;
  const h = Math.floor(r / 60);
  const min = r % 60;
  return min ? `${h} h ${min} min` : `${h} h`;
}

/** How long finished runs on a sheet actually took (data-entry time), to check the estimate. */
export function actualRunMinutes(db: DbState, templateId: string): { runs: number; avg: number } | null {
  const secs = db.records
    .filter((r) => r.active && r.draftId)
    .map((r) => db.drafts.find((d) => d.id === r.draftId))
    .filter((d): d is NonNullable<typeof d> => Boolean(d) && d!.templateId === templateId && d!.elapsedSeconds > 0)
    .map((d) => d.elapsedSeconds);
  if (!secs.length) return null;
  const recent = secs.slice(-10);
  return { runs: recent.length, avg: recent.reduce((a, b) => a + b, 0) / recent.length / 60 };
}

// ----------------------------------------------------------------------------------------------
// Spreading work across days the user picked on the calendar
// ----------------------------------------------------------------------------------------------

export interface SpreadDay {
  date: string;
  items: PlanItem[];
  minutes: number;
  /** Items placed after their due date (there was no earlier picked day with room). */
  late: string[];
  /** Over the bench hours or item limit for a day. */
  over: boolean;
}

export interface SpreadResult {
  days: SpreadDay[];
  /** Picked days left out because they're days off or not work days. */
  skipped: string[];
  /** Minutes assumed for items whose sheet has no time per unit. */
  assumedMinutes: number;
}

/**
 * Spreads items across the picked days so each day carries about the same bench time:
 * - items on the same sheet (then the same type) stay together where they fit, to save set-ups;
 * - each group goes on the least-loaded day that's still on or before its due date;
 * - a group too big for a fair share is split across days, earliest due first.
 * Items with no time per unit count as the typical time of the others (30 min if none have one).
 */
export function spreadAcross(items: PlanItem[], picked: string[], o: PlanOptions, opts: { includeNonWorkDays?: boolean } = {}): SpreadResult {
  const sortedDays = [...new Set(picked)].sort();
  const days = sortedDays.filter((d) => opts.includeNonWorkDays || isWorkDay(d, o));
  const skipped = sortedDays.filter((d) => !days.includes(d));
  const known = items.map((i) => i.minutes).filter((m): m is number => m !== undefined && m > 0).sort((a, b) => a - b);
  const assumed = known.length ? known[Math.floor(known.length / 2)] : 30;
  const mins = (i: PlanItem) => (i.minutes && i.minutes > 0 ? i.minutes : assumed);
  const out: SpreadDay[] = days.map((date) => ({ date, items: [], minutes: 0, late: [], over: false }));
  if (!out.length) return { days: out, skipped, assumedMinutes: assumed };

  const total = items.reduce((n, i) => n + mins(i), 0);
  const fair = total / out.length;
  // Each day's fair share of the bench time.
  const share = fair;

  // Groups: same sheet, kept in due order.
  const groups = new Map<string, PlanItem[]>();
  for (const it of [...items].sort((a, b) => a.needBy.localeCompare(b.needBy) || a.assetId.localeCompare(b.assetId))) {
    const k = `${it.typeKey}|${it.templateKey}`;
    groups.set(k, [...(groups.get(k) ?? []), it]);
  }
  // Earliest-due groups first, then bigger ones, so tight deadlines get the early days.
  const order = [...groups.values()].sort((a, b) => a[0].needBy.localeCompare(b[0].needBy) || b.length - a.length);

  const place = (chunk: PlanItem[]) => {
    const needBy = chunk[0].needBy;
    const eligible = out.filter((d) => d.date <= needBy);
    const pool = eligible.length ? eligible : out;
    // Least loaded; ties go to the earliest day.
    const day = pool.reduce((best, d) => (d.minutes < best.minutes - 0.5 ? d : best), pool[0]);
    day.items.push(...chunk);
    day.minutes += chunk.reduce((n, i) => n + mins(i), 0);
    for (const i of chunk) if (i.needBy < day.date) day.late.push(i.assetId);
  };

  for (const g of order) {
    // Split a group into chunks no bigger than a day's share (and the item limit), but keep
    // at least one item per chunk.
    let chunk: PlanItem[] = [];
    let chunkMin = 0;
    for (const it of g) {
      const m = mins(it);
      if (chunk.length && (chunkMin + m > share * 1.05 || chunk.length >= o.dayLimit)) {
        place(chunk);
        chunk = [];
        chunkMin = 0;
      }
      chunk.push(it);
      chunkMin += m;
    }
    if (chunk.length) place(chunk);
  }

  // Smooth: move single items from the busiest day to the lightest when it narrows the gap and
  // doesn't make the item late.
  for (let pass = 0; pass < items.length; pass++) {
    const busiest = out.reduce((a, b) => (b.minutes > a.minutes ? b : a));
    const lightest = out.reduce((a, b) => (b.minutes < a.minutes ? b : a));
    const gap = busiest.minutes - lightest.minutes;
    const candidate = [...busiest.items]
      .filter((i) => mins(i) < gap && i.needBy >= lightest.date)
      .sort((a, b) => {
        // Prefer moving an item whose sheet is already on the lighter day, then the smallest.
        const sa = lightest.items.some((x) => x.templateKey === a.templateKey) ? 0 : 1;
        const sb = lightest.items.some((x) => x.templateKey === b.templateKey) ? 0 : 1;
        return sa - sb || Math.abs(gap / 2 - mins(a)) - Math.abs(gap / 2 - mins(b));
      })[0];
    if (!candidate) break;
    busiest.items = busiest.items.filter((i) => i !== candidate);
    busiest.minutes -= mins(candidate);
    busiest.late = busiest.late.filter((id) => id !== candidate.assetId);
    lightest.items.push(candidate);
    lightest.minutes += mins(candidate);
  }

  for (const d of out) {
    d.items = orderDay(d.items);
    d.over = (o.dayMinutes > 0 && d.minutes > o.dayMinutes) || d.items.length > o.dayLimit;
  }
  return { days: out, skipped, assumedMinutes: assumed };
}
