/**
 * Working out one calibration point during a run (D9, D10): its limits, where its CPU came from,
 * MU, TUR, and for each reading (As Found, As Left) pass/fail with the PoC flags.
 * Pure functions, so the run screen and the tests use the same rules.
 */

import { CalibrationAsset, CpuSource, GuardbandFlag, PointResult, TestPoint, UncertaintyTable } from "../types/metrology";
import { evaluateToleranceFormula, parseReading, toleranceLimits } from "./metrologyMath";
import { evaluateFormula } from "./formula";
import { stdsOfPoint } from "./standards";
import { activeTableFor, computeMU, computeTUR, findCoveringEntry, pocBetween, resolutionForPoint } from "./uncertainty";

/** INFO: written down, not judged (entered values, calculated rows with no tolerance). NA: a check marked N/A. */
export type ReadingState = "PENDING" | "INVALID" | "SPEC_ERROR" | "PASS" | "WARNING" | "REVIEW" | "FAIL" | "INFO" | "NA";

export interface ReadingEval {
  state: ReadingState;
  value?: number;
  /** Probability of conformance 0–1, when there's an MU and PoC is on. */
  poc?: number;
  message?: string;
}

export interface PointEval {
  found: ReadingEval;
  left: ReadingEval;
  /** As Left when one was entered, otherwise As Found. */
  final: ReadingEval;
  adjusted: boolean;
  tolerance: number;
  low?: number;
  high?: number;
  lowText?: string;
  highText?: string;
  specError?: string;
  standardId: string;
  cpu?: number;
  cpuK?: number;
  cpuSource: CpuSource;
  /** CPU came from the standard's table, so it can't be typed over. */
  cpuLocked: boolean;
  resolution?: number;
  mu?: number;
  tur?: number;
  /** Problem with the uncertainty inputs, shown on the row. */
  uncertaintyMessage?: string;
}

export interface EvalContext {
  runStandardId: string;
  tables: UncertaintyTable[];
  asset: Pick<CalibrationAsset, "resolution"> | undefined;
  userId: string;
  uncertaintyOn: boolean;
  pocOn: boolean;
  /** PoC levels as fractions: below warn → Warning, below review → Needs review. */
  warnLevel: number;
  reviewLevel: number;
  muK: number;
}

const NONE: CpuSource = { kind: "None" };

/**
 * `inputs`: what the run gives a modular budget at this point, e.g. the values of the function's
 * tagged rows (W, P) and the thread size and pitch from the designation.
 */
/** A unit-under-test factor's value → standard uncertainty: normal is taken as a standard deviation. */
const UUT_DIVISOR: Record<string, number> = { normal: 1, rectangular: Math.sqrt(3), triangular: Math.sqrt(6), "u-shaped": Math.SQRT2 };

export function evaluatePoint(pt: TestPoint, ctx: EvalContext, inputs: Record<string, number | undefined> = {}): PointEval {
  const pending: ReadingEval = { state: "PENDING" };
  const standardIds = stdsOfPoint(pt);
  const standardId = standardIds[0] || ctx.runStandardId;
  if (pt.rowKind === "label") {
    return { found: pending, left: pending, final: pending, adjusted: false, tolerance: 0, standardId, cpuSource: NONE, cpuLocked: false };
  }
  // Pass/fail checks: the reading is the word itself.
  if (pt.rowKind === "check") {
    const word = (t: string): ReadingEval => {
      const v = t.trim().toLowerCase();
      if (!v) return pending;
      if (v === "pass") return { state: "PASS" };
      if (v === "fail") return { state: "FAIL" };
      if (v === "n/a" || v === "na") return { state: "NA" };
      return { state: "INVALID", message: `"${t}" isn't Pass, Fail or N/A` };
    };
    const found = word(pt.asFound);
    const hasLeft = pt.asLeft.trim() !== "";
    const left = word(pt.asLeft);
    return { found, left, final: hasLeft ? left : found, adjusted: hasLeft && pt.asLeft.trim().toLowerCase() !== pt.asFound.trim().toLowerCase(), tolerance: 0, standardId, cpuSource: NONE, cpuLocked: false };
  }
  // Written-down values, and calculated rows with no tolerance: recorded, not judged.
  if (pt.rowKind === "input" || (pt.rowKind === "calc" && !pt.toleranceSpec.trim())) {
    const info = (t: string): ReadingEval => {
      if (pt.calcError) return { state: "SPEC_ERROR", message: pt.calcError };
      if (!t.trim()) return pending;
      const v = parseReading(t);
      return v === null ? { state: "INVALID", message: `"${t}" isn't a number` } : { state: "INFO", value: v };
    };
    const found = info(pt.asFound);
    const hasLeft = pt.asLeft.trim() !== "";
    const left = info(pt.asLeft);
    return { found, left, final: hasLeft ? left : found, adjusted: hasLeft && left.value !== found.value, tolerance: 0, standardId, cpuSource: NONE, cpuLocked: false };
  }

  const tolResult = evaluateToleranceFormula(pt.toleranceSpec, pt.nominal, pt.fullScale, pt.unit);
  const specError = !pt.toleranceSpec.trim() ? "The sheet has no tolerance for this point" : tolResult.error;
  const lim = specError ? undefined : toleranceLimits(pt.nominal, tolResult.value, pt.resolution, pt.toleranceDirection);

  // --- Uncertainty: CPU from the standard's table (locked) or typed; MU adds the resolution ---
  let cpu: number | undefined;
  let cpuK: number | undefined;
  let cpuSource: CpuSource = NONE;
  let cpuLocked = false;
  let uncertaintyMessage: string | undefined;
  let resolution: number | undefined;
  if (ctx.uncertaintyOn) {
    const ids = standardIds.length ? standardIds : [standardId].filter(Boolean);
    // 1. An entry for exactly this set of standards (from a budget that names them together).
    let cover: ReturnType<typeof findCoveringEntry> = undefined;
    for (const sid of ids) {
      const c = findCoveringEntry(activeTableFor(ctx.tables, sid), pt.sectionName, pt.nominal, pt.unit, ids.filter((x) => x !== sid), inputs);
      if (c) {
        cover = c;
        break;
      }
    }
    // 2. Several standards, each with its own entry: combined by root-sum-square of standard uncertainties.
    let combined: { cpu: number; parts: { standardId: string; tableId: string; tableVersion: number; entryId: string }[] } | { error: string } | undefined;
    if (!cover && ids.length > 1) {
      const parts: { standardId: string; tableId: string; tableVersion: number; entryId: string }[] = [];
      let sumSq = 0;
      for (const sid of ids) {
        const c = findCoveringEntry(activeTableFor(ctx.tables, sid), pt.sectionName, pt.nominal, pt.unit, [], inputs);
        if (!c) {
          combined = { error: `${sid} has no table entry for ${pt.sectionName} at ${pt.nominal} ${pt.unit}; type the CPU or add a budget for these standards together` };
          break;
        }
        if ("error" in c) {
          combined = c;
          break;
        }
        sumSq += (c.cpu / (c.k ?? (c.entry.k || 2))) ** 2;
        parts.push({ standardId: sid, tableId: c.table.id, tableVersion: c.table.tableVersion, entryId: c.entry.id });
      }
      if (!combined) combined = { cpu: 2 * Math.sqrt(sumSq), parts };
    }
    if (cover && "error" in cover) uncertaintyMessage = cover.error;
    else if (cover) {
      cpu = cover.cpu;
      cpuK = cover.k ?? cover.entry.k;
      cpuLocked = true;
      cpuSource = { kind: "Table", tableId: cover.table.id, tableVersion: cover.table.tableVersion, entryId: cover.entry.id, ...(cover.inputs ? { inputs: cover.inputs } : {}) };
    } else if (combined && !("error" in combined)) {
      cpu = combined.cpu;
      cpuK = 2;
      cpuLocked = true;
      cpuSource = { kind: "Combined", parts: combined.parts };
    } else {
      // A table that can't be read is a problem; a standard with no entry just means typing the CPU,
      // as with one standard.
      if (combined && "error" in combined && !/has no table entry/.test(combined.error) && !(pt.cpuTyped ?? "").trim()) uncertaintyMessage = combined.error;
      const typed = (pt.cpuTyped ?? "").trim();
      if (typed) {
        const ev = evaluateToleranceFormula(typed, pt.nominal, pt.fullScale, pt.unit);
        if (ev.error) uncertaintyMessage = `CPU: ${ev.error}`;
        else {
          cpu = ev.value;
          cpuK = 2;
          cpuSource = { kind: "Typed", userId: ctx.userId };
        }
      }
    }
    const res = resolutionForPoint(ctx.asset, pt.resolution, pt.unit);
    if (res.error) uncertaintyMessage = uncertaintyMessage ?? res.error;
    resolution = res.value;
  }
  // The unit under test's side, from the sheet: how it's read, and its other factors.
  const uutExtra: number[] = [];
  for (const f of pt.uut?.factors ?? []) {
    if (!f.value.trim()) continue;
    const ev = evaluateToleranceFormula(f.value, pt.nominal, pt.fullScale, pt.unit);
    if (ev.error) {
      uncertaintyMessage = uncertaintyMessage ?? `${f.name || "A unit-under-test factor"}: ${ev.error}`;
      continue;
    }
    uutExtra.push(Math.abs(ev.value) / UUT_DIVISOR[f.distribution]);
  }
  const mu = ctx.uncertaintyOn && cpu !== undefined ? computeMU(cpu, cpuK ?? 2, resolution, ctx.muK, { readout: pt.uut?.readout, extra: uutExtra }) : undefined;
  const tur = ctx.uncertaintyOn && !specError ? computeTUR(tolResult.value, cpu, pt.toleranceDirection) : undefined;

  const check = (text: string): ReadingEval => {
    if (pt.calcError) return { state: "SPEC_ERROR", message: pt.calcError };
    if (!text.trim()) return { state: "PENDING" };
    const v = parseReading(text);
    if (v === null) return { state: "INVALID", message: `"${text}" isn't a number` };
    if (specError || !lim) return { state: "SPEC_ERROR", value: v, message: `Tolerance: ${specError}` };
    if (uncertaintyMessage) return { state: "SPEC_ERROR", value: v, message: uncertaintyMessage };
    // A reading outside the limits is a plain Fail, whatever the uncertainty (D9).
    if (v < lim.low || v > lim.high) return { state: "FAIL", value: v };
    const poc = ctx.uncertaintyOn && ctx.pocOn ? pocBetween(v, lim.low, lim.high, mu, ctx.muK) : undefined;
    if (poc !== undefined && poc < ctx.reviewLevel) return { state: "REVIEW", value: v, poc };
    if (poc !== undefined && poc < ctx.warnLevel) return { state: "WARNING", value: v, poc };
    return { state: "PASS", value: v, poc };
  };

  const found = check(pt.asFound);
  const left = check(pt.asLeft);
  const hasLeft = pt.asLeft.trim() !== "";
  const adjusted = hasLeft && left.value !== undefined && left.value !== found.value;
  return {
    found,
    left,
    final: hasLeft ? left : found,
    adjusted,
    tolerance: tolResult.value,
    low: lim?.low,
    high: lim?.high,
    lowText: lim?.lowText,
    highText: lim?.highText,
    specError,
    standardId,
    cpu,
    cpuK,
    cpuSource,
    cpuLocked,
    resolution,
    mu,
    tur,
    uncertaintyMessage,
  };
}

export const toPointResult = (s: ReadingState): PointResult | undefined =>
  s === "PASS" || s === "WARNING" || s === "REVIEW" ? "Pass" : s === "FAIL" ? "Fail" : undefined;

export const toFlag = (s: ReadingState): GuardbandFlag | undefined => (s === "WARNING" ? "Warning" : s === "REVIEW" ? "Needs review" : undefined);

/** The values on a row that count as an edit, as one comparable string. */
export function rowKey(pt: TestPoint): string {
  return [pt.asFound.trim(), pt.asLeft.trim(), stdsOfPoint(pt).join(","), (pt.cpuTyped ?? "").trim()].join("\u0001");
}

/** "found 10.00002, left —" (plus the standard and typed CPU when set), for session snapshots. */
export function rowText(pt: TestPoint): string {
  const parts = [`found ${pt.asFound.trim() || "—"}`, `left ${pt.asLeft.trim() || "—"}`];
  if (stdsOfPoint(pt).length) parts.push(`std ${stdsOfPoint(pt).join(" + ")}`);
  if (pt.cpuTyped?.trim()) parts.push(`CPU ${pt.cpuTyped.trim()}`);
  return parts.join(", ");
}

/** Rows that take a reading or result: everything but labels. */
export const isMeasured = (p: Pick<TestPoint, "rowKind">) => p.rowKind !== "label";

/** Rounds a worked-out value to the row's resolution, or to 10 significant figures. */
function formatCalc(v: number, resolution?: number): string {
  if (resolution && resolution > 0) {
    const dec = Math.max(0, Math.min(12, Math.ceil(-Math.log10(resolution) - 1e-9)));
    return v.toFixed(dec);
  }
  return String(Number(v.toPrecision(10)));
}

/**
 * Works out calculated rows from the rows their formulas name (by tag), for As Found and As Left.
 * As Left uses each row's As Left where one was typed, else its As Found; a calculated As Left is
 * only filled in when it differs. Returns the same array when nothing changed.
 */
export function applyCalcs(points: TestPoint[]): TestPoint[] {
  const calcs = points.filter((p) => p.rowKind === "calc");
  if (!calcs.length) return points;
  const found: Record<string, number | undefined> = {};
  const left: Record<string, number | undefined> = {};
  const known = new Set<string>();
  for (const p of points) {
    if (!p.tag || p.rowKind === "label" || p.rowKind === "check") continue;
    const k = p.tag.toLowerCase();
    known.add(k);
    if (p.rowKind === "calc") continue;
    const f = parseReading(p.asFound);
    const l = p.asLeft.trim() ? parseReading(p.asLeft) : f;
    found[k] = f ?? undefined;
    left[k] = l ?? undefined;
  }
  for (const k of known) {
    if (!(k in found)) found[k] = undefined;
    if (!(k in left)) left[k] = undefined;
  }
  const out = new Map<string, Pick<TestPoint, "asFound" | "asLeft" | "calcError">>();
  // Calculated rows can use each other: a few passes settle the chain.
  for (let pass = 0; pass < calcs.length + 1; pass++) {
    let changed = false;
    for (const c of calcs) {
      const f = evaluateFormula(c.formula ?? "", found);
      const l = evaluateFormula(c.formula ?? "", left);
      const res: Pick<TestPoint, "asFound" | "asLeft" | "calcError"> = f.error
        ? { asFound: "", asLeft: "", calcError: `Formula: ${f.error}` }
        : {
            asFound: f.value !== undefined ? formatCalc(f.value, c.resolution) : "",
            asLeft: l.value !== undefined && f.value !== undefined && formatCalc(l.value, c.resolution) !== formatCalc(f.value, c.resolution) ? formatCalc(l.value, c.resolution) : "",
            calcError: undefined,
          };
      const prev = out.get(c.id);
      if (!prev || prev.asFound !== res.asFound || prev.asLeft !== res.asLeft || prev.calcError !== res.calcError) {
        out.set(c.id, res);
        changed = true;
      }
      if (c.tag) {
        const k = c.tag.toLowerCase();
        found[k] = res.asFound ? Number(res.asFound) : undefined;
        left[k] = res.asLeft ? Number(res.asLeft) : found[k];
      }
    }
    if (!changed) break;
  }
  let any = false;
  const next = points.map((p) => {
    const r = out.get(p.id);
    if (!r || (r.asFound === p.asFound && r.asLeft === p.asLeft && r.calcError === p.calcError)) return p;
    any = true;
    return { ...p, ...r };
  });
  return any ? next : points;
}
