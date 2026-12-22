/**
 * Uncertainty budgets (GUM): each contributor's standard uncertainty from its value and
 * distribution, combined by root-sum-square with sensitivity coefficients, effective degrees of
 * freedom by Welch–Satterthwaite, and the coverage factor for ~95.45 % from Student's t.
 *
 * A budget is the CALIBRATION PROCESS UNCERTAINTY (CPU) only: the standards, method, environment
 * and operator. It goes into the standard's uncertainty table. The unit under test's side
 * (resolution, how it's read, its own factors) is set on the datasheet, and each run adds it to
 * the CPU to give MU. Older budgets' unit-under-test lines are left out.
 */

import type { BudgetContributor, BudgetInput, Distribution, UncertaintyBudget } from "../types/metrology";
import { evaluateFormula } from "./formula";
import { evaluateToleranceFormula, formatMetrologyNumber, parseReading, unitScale } from "./metrologyMath";

export const DISTRIBUTIONS: { value: Distribution; label: string; divisor: (k?: number) => number; hint: string }[] = [
  { value: "normal", label: "Normal", divisor: (k) => (k && k > 0 ? k : 2), hint: "A stated uncertainty with its k (certificates), or a Type A standard deviation (k = 1)." },
  { value: "rectangular", label: "Rectangular", divisor: () => Math.sqrt(3), hint: "Equal chance anywhere inside ±a: specs, resolution, drift, limits with no better information." },
  { value: "triangular", label: "Triangular", divisor: () => Math.sqrt(6), hint: "Values near the middle are likelier than near ±a, e.g. two rectangular effects combined, or reading an analog scale." },
  { value: "u-shaped", label: "U-shaped", divisor: () => Math.SQRT2, hint: "Values sit near ±a: RF mismatch, temperature cycling around a set point." },
];

export function divisorFor(c: Pick<BudgetContributor, "distribution" | "k" | "divisorOverride">): number {
  if (c.divisorOverride && c.divisorOverride > 0) return c.divisorOverride;
  return DISTRIBUTIONS.find((d) => d.value === c.distribution)?.divisor(c.k) ?? 1;
}

/** Sample standard deviation and mean of readings typed as text. */
export function readingsStats(text: string): { n: number; mean: number; s: number } | null {
  const vals = text
    .split(/[\s,;]+/)
    .map((x) => parseReading(x))
    .filter((x): x is number => x !== null);
  if (vals.length < 2) return null;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const s = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (vals.length - 1));
  return { n: vals.length, mean, s };
}

/**
 * Mismatch limits from source and load reflection magnitudes (|Γ|): the power error lies within
 * (1 ± |Γs||Γl|)² − 1, i.e. about ±2|Γs||Γl|. Returned as a percent of reading, U-shaped.
 */
export function mismatchPercent(gammaSource: number, gammaLoad: number): number {
  const g = Math.abs(gammaSource * gammaLoad);
  return ((1 + g) ** 2 - 1) * 100;
}

/** VSWR to |Γ|. */
export const vswrToGamma = (vswr: number) => (vswr - 1) / (vswr + 1);

/** Thermal expansion effects on a length L (in L's unit): α in 1/°C, temperatures in °C. */
export function thermalLimits(L: number, alpha: number, dT: number): number {
  return Math.abs(L * alpha * dT);
}

export interface ContributorResult {
  id: string;
  /** Half-width or stated value in the budget's unit, at this point. */
  value?: number;
  /** Standard uncertainty u = value / divisor, in the budget's unit. */
  u?: number;
  /** |c| × u. */
  cu?: number;
  dof: number;
  divisor: number;
  /** Share of the CPU's combined variance, 0–1. */
  share?: number;
  error?: string;
}

export interface BudgetResult {
  at: number;
  rows: ContributorResult[];
  /** Combined standard uncertainty of the CPU contributors. */
  uc: number;
  veff: number;
  k: number;
  /** Expanded CPU. */
  U: number;
  errors: string[];
  /** A modular budget's inputs as used at this point (plus L). */
  inputs?: Record<string, number>;
  inputsFrom?: Record<string, "run" | "formula" | "default">;
}

// Non-SI length and pressure units, to a base unit (m, Pa), for contributors given in other units.
const LENGTH: Record<string, number> = { m: 1, cm: 1e-2, mm: 1e-3, "µm": 1e-6, um: 1e-6, nm: 1e-9, in: 0.0254, mil: 2.54e-5, "µin": 2.54e-8, uin: 2.54e-8, ft: 0.3048 };
const PRESSURE: Record<string, number> = { Pa: 1, kPa: 1e3, MPa: 1e6, bar: 1e5, mbar: 100, psi: 6894.757293, inHg: 3386.389, inH2O: 249.08891, mmHg: 133.322387 };

/** Factor from one unit to another: SI prefixes, inch/mm-style lengths and pressure units. Null if unrelated. */
export function unitFactor(from: string, to: string): number | null {
  const direct = unitScale(from, to);
  if (direct !== null) return direct;
  for (const table of [LENGTH, PRESSURE]) if (table[from] !== undefined && table[to] !== undefined) return table[from] / table[to];
  return null;
}

// ---------------------------------------------------------------------------------------------
// Modular budgets: inputs given by the run, by formulas, or by default
// ---------------------------------------------------------------------------------------------

/**
 * Works out a budget's inputs at a point. Each input takes, in order: a value the run gives (a
 * sheet row tagged with its name, or the thread designation), its formula of earlier inputs and
 * L, or its default. L is the point (the nominal) in the budget's unit.
 */
export function resolveInputs(
  inputs: BudgetInput[] | undefined,
  at: number,
  given: Record<string, number | undefined> = {}
): { vars: Record<string, number>; from: Record<string, "run" | "formula" | "default">; errors: string[] } {
  const vars: Record<string, number> = { L: Math.abs(at) };
  const from: Record<string, "run" | "formula" | "default"> = {};
  const errors: string[] = [];
  const g = new Map(Object.entries(given).filter(([, v]) => v !== undefined && Number.isFinite(v)).map(([k, v]) => [k.toLowerCase(), v as number]));
  for (const i of inputs ?? []) {
    const name = i.name.trim();
    if (!name) continue;
    const run = g.get(name.toLowerCase());
    if (run !== undefined) {
      vars[name] = run;
      from[name] = "run";
      continue;
    }
    if (i.formula?.trim()) {
      const r = evaluateFormula(i.formula, vars);
      if (r.error || r.value === undefined || !Number.isFinite(r.value)) errors.push(`Input ${name}: ${r.error ?? "can't be worked out"}`);
      else {
        vars[name] = r.value;
        from[name] = "formula";
      }
      continue;
    }
    if (i.value !== undefined && Number.isFinite(i.value)) {
      vars[name] = i.value;
      from[name] = "default";
    } else errors.push(`Input ${name} has no value`);
  }
  return { vars, from, errors };
}

/**
 * Thread size and pitch from a designation in text: "1/4-20 UNC-2B", "#10-32 UNF", "0.750-16",
 * "M6x1". Returns D (major diameter, in) and TPI (threads per inch; metric pitch converted).
 */
export function threadFromText(text: string): { D: number; TPI: number } | null {
  const m = /M\s?(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/i.exec(text);
  if (m) return { D: Number(m[1]) / 25.4, TPI: 25.4 / Number(m[2]) };
  const u = /(?:#\s?(\d{1,2})|(\d+\s?\d*\/\d+|\d*\.\d+|\d+))\s*-\s*(\d{1,3})(?!\d)/.exec(text);
  if (!u) return null;
  const tpi = Number(u[3]);
  let D: number;
  if (u[1] !== undefined) D = 0.06 + 0.013 * Number(u[1]);
  else {
    const t = u[2].trim();
    if (t.includes("/")) {
      // "1 1/4" or "1/4"
      const [whole, frac] = t.includes(" ") ? t.split(/\s+/) : ["0", t];
      const [a, b] = frac.split("/").map(Number);
      D = Number(whole) + a / b;
    } else D = Number(t);
  }
  if (!(D > 0) || !(tpi > 0)) return null;
  return { D, TPI: tpi };
}

/** Value of one contributor, in the budget unit, at the evaluation point. */
function contributorValue(c: BudgetContributor, at: number, budgetUnit: string, vars: Record<string, number> = { L: Math.abs(at) }): { value?: number; dof?: number; error?: string } {
  const conv = (v: number) => {
    if (!c.unit || !budgetUnit || c.unit === budgetUnit || c.input === "percent") return v;
    const f = unitFactor(c.unit, budgetUnit);
    if (f === null) throw new Error(`Can't convert ${c.unit} to ${budgetUnit}`);
    return v * f;
  };
  try {
    switch (c.input) {
      case "readings": {
        const st = readingsStats(c.readings ?? "");
        if (!st) return { error: "Enter at least 2 readings" };
        // Uncertainty of the mean of n readings when the run averages them, else of one reading.
        const n = c.meanOf && c.meanOf > 0 ? c.meanOf : 1;
        return { value: conv(st.s / Math.sqrt(n)), dof: st.n - 1 };
      }
      case "mismatch": {
        const gs = c.gammaSource ?? 0;
        const gl = c.gammaLoad ?? 0;
        const pct = mismatchPercent(gs, gl);
        return { value: budgetUnit === "%" ? pct : (pct / 100) * Math.abs(at) };
      }
      case "thermal": {
        const L = c.length ?? Math.abs(at);
        const v = thermalLimits(L, c.alpha ?? 0, c.deltaT ?? 0);
        return { value: conv(v) };
      }
      case "formula": {
        if (!(c.value ?? "").trim()) return { error: "Enter a formula" };
        const r = evaluateFormula(c.value ?? "", vars);
        if (r.error || r.value === undefined) return { error: r.error ?? "Can't work it out" };
        return { value: conv(r.value) };
      }
      case "percent": {
        // A percent of reading, in a budget kept in absolute units, or as-is in a % budget.
        const p = Number(c.value);
        if (!Number.isFinite(p)) return { error: "Enter a number" };
        return { value: budgetUnit === "%" ? p : (p / 100) * Math.abs(at) };
      }
      default: {
        // A spec like "0.0002", "5ppm + 1µV", "0.02%rdg", evaluated at the point, in the budget unit.
        if (!(c.value ?? "").trim()) return { error: "Enter a value" };
        // Plain numbers are in the contributor's unit (or the budget's); suffixes like µV convert to it.
        const own = budgetUnit === "%" ? undefined : c.unit || budgetUnit;
        const ev = evaluateToleranceFormula(c.value ?? "", at, undefined, own);
        if (ev.error) return { error: ev.error };
        return { value: budgetUnit === "%" ? ev.value : conv(ev.value) };
      }
    }
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Student's t two-sided coverage factor for ~95.45 % (k = 2 at infinite dof). */
export function coverageFactor(dof: number, p = 0.9545): number {
  if (!Number.isFinite(dof) || dof > 1e4) return normalQuantile(0.5 + p / 2);
  const target = 0.5 + p / 2;
  let lo = 0;
  let hi = 200;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (studentCdf(mid, dof) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function normalQuantile(p: number): number {
  // Acklam's approximation (upper tail, p > 0.9758), good to ~1e-9 for this use.
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

function lnGamma(x: number): number {
  const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const v of g) ser += v / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/** Regularized incomplete beta I_x(a, b), by continued fraction. */
function betaInc(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  const cf = (xx: number, aa: number, bb: number) => {
    let c = 1;
    let d = 1 - ((aa + bb) * xx) / (aa + 1);
    if (Math.abs(d) < 1e-30) d = 1e-30;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 200; m++) {
      const m2 = 2 * m;
      let aa1 = (m * (bb - m) * xx) / ((aa + m2 - 1) * (aa + m2));
      d = 1 + aa1 * d;
      if (Math.abs(d) < 1e-30) d = 1e-30;
      c = 1 + aa1 / c;
      if (Math.abs(c) < 1e-30) c = 1e-30;
      d = 1 / d;
      h *= d * c;
      aa1 = (-(aa + m) * (aa + bb + m) * xx) / ((aa + m2) * (aa + m2 + 1));
      d = 1 + aa1 * d;
      if (Math.abs(d) < 1e-30) d = 1e-30;
      c = 1 + aa1 / c;
      if (Math.abs(c) < 1e-30) c = 1e-30;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 3e-12) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (bt * cf(x, a, b)) / a : 1 - (bt * cf(1 - x, b, a)) / b;
}

function studentCdf(t: number, v: number): number {
  const x = v / (v + t * t);
  const tail = 0.5 * betaInc(x, v / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}

/** Works out the budget at one point (the nominal that %rdg terms apply to), with the run's inputs for a modular budget. */
/** A line about the unit under test (older budgets): not part of the CPU; the datasheet covers it. */
export function isUutLine(c: Pick<BudgetContributor, "inCpu" | "category">): boolean {
  return c.inCpu === false || c.category === "Unit under test";
}

export function evaluateBudget(b: Pick<UncertaintyBudget, "contributors" | "unit" | "kMode" | "fixedK" | "inputs">, at: number, given: Record<string, number | undefined> = {}): BudgetResult {
  const rows: ContributorResult[] = [];
  const inp = resolveInputs(b.inputs, at, given);
  const errors: string[] = [...inp.errors];
  for (const c of b.contributors.filter((x) => x.active !== false && !isUutLine(x))) {
    const v = contributorValue(c, at, b.unit, inp.vars);
    const divisor = c.input === "readings" ? 1 : divisorFor(c);
    const dof = v.dof ?? (c.dof && c.dof > 0 ? c.dof : Infinity);
    if (v.error || v.value === undefined) {
      rows.push({ id: c.id, dof, divisor, error: v.error });
      errors.push(`${c.name || "A contributor"}: ${v.error}`);
      continue;
    }
    const u = Math.abs(v.value) / divisor;
    let sens = c.sensitivity ?? 1;
    if (c.sensitivityFormula?.trim()) {
      const r = evaluateFormula(c.sensitivityFormula, inp.vars);
      if (r.error || r.value === undefined) {
        rows.push({ id: c.id, dof, divisor, error: `Sensitivity: ${r.error ?? "can't be worked out"}` });
        errors.push(`${c.name || "A contributor"}: sensitivity ${r.error ?? "can't be worked out"}`);
        continue;
      }
      sens = r.value;
    }
    const cu = Math.abs(sens) * u;
    rows.push({ id: c.id, value: v.value, u, cu, dof, divisor });
  }
  const uc = Math.sqrt(rows.filter((r) => r.cu !== undefined).reduce((s, r) => s + r.cu! ** 2, 0));
  const wsDen = rows.filter((r) => r.cu !== undefined && Number.isFinite(r.dof)).reduce((s, r) => s + r.cu! ** 4 / r.dof, 0);
  const veff = wsDen > 0 ? uc ** 4 / wsDen : Infinity;
  const k = b.kMode === "fixed" ? b.fixedK ?? 2 : coverageFactor(veff);
  for (const r of rows) if (r.cu !== undefined) r.share = uc > 0 ? r.cu ** 2 / uc ** 2 : 0;
  return { at, rows, uc, veff, k, U: k * uc, errors, inputs: inp.vars, inputsFrom: inp.from };
}

/** Rounds a positive value UP to `sig` significant figures, so a stated value never understates. */
export function ceilSig(v: number, sig = 2): number {
  if (!(v > 0) || !Number.isFinite(v)) return v;
  const e = Math.floor(Math.log10(v)) - (sig - 1);
  const step = 10 ** e;
  // Guard against 1.2000000001 becoming 1.3 from float noise.
  const n = Math.ceil(v / step - 1e-9);
  return Number((n * step).toFixed(Math.max(0, -e)));
}

export interface CpuLine {
  /** Expanded CPU written as a table spec ("a%rdg + b", or one value). */
  spec: string;
  k: number;
  low: BudgetResult;
  high: BudgetResult;
  /** CPU = slope × x + intercept, both rounded up (absolute budgets that grow with x). */
  slope?: number;
  intercept?: number;
}

/**
 * The CPU as a table spec over the budget's range. In a % budget it's a percent of reading. In
 * absolute units the budget is worked out at both ends and written as a straight line
 * CPU = m·x + b ("a%rdg + b") when it grows with the reading, else as the larger value.
 *
 * The RSS of terms that each grow in a straight line with x is a convex curve, so it lies under
 * the chord joining its ends: the line through the two end values, with m and b rounded up,
 * never states less than the full RSS anywhere in the range (lineCheck shows this).
 */
export function cpuSpecFor(b: UncertaintyBudget): CpuLine {
  const low = evaluateBudget(b, b.rangeLow);
  const high = evaluateBudget(b, b.rangeHigh);
  const k = Math.max(low.k, high.k);
  const round = (v: number) => formatMetrologyNumber(v, 3);
  if (b.unit === "%") return { spec: `${round(ceilSig(Math.max(low.U, high.U), 3))}%rdg`, k, low, high };
  const x0 = Math.abs(b.rangeLow);
  const x1 = Math.abs(b.rangeHigh);
  if (x1 > x0 && high.U > low.U) {
    const slope = (high.U - low.U) / (x1 - x0);
    const floor = low.U - slope * x0;
    if (floor >= 0) {
      const m = ceilSig(slope, 3);
      const c = floor > 0 ? ceilSig(floor, 3) : 0;
      const pct = m * 100;
      return { spec: c > 0 ? `${round(pct)}%rdg + ${round(c)}` : `${round(pct)}%rdg`, k, low, high, slope: m, intercept: c };
    }
  }
  return { spec: `${round(ceilSig(Math.max(low.U, high.U), 3))}`, k, low, high };
}

/** The stated line against the full RSS across the range: the line must never be below it. */
export function lineCheck(b: UncertaintyBudget, fractions = [0, 0.1, 0.25, 0.5, 0.75, 1]): { at: number; rss: number; line: number; margin: number }[] {
  const cpu = cpuSpecFor(b);
  return fractions.map((f) => {
    const at = b.rangeLow + (b.rangeHigh - b.rangeLow) * f;
    const rss = evaluateBudget(b, at).U;
    const line = cpu.slope !== undefined ? cpu.slope * Math.abs(at) + (cpu.intercept ?? 0) : Math.max(cpu.low.U, cpu.high.U);
    return { at, rss, line, margin: line - rss };
  });
}

/** Counts of contributors by basis, for "3 placeholders still to replace". */
export function basisCounts(b: Pick<UncertaintyBudget, "contributors">): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of b.contributors.filter((x) => x.active !== false)) if (c.basis) out[c.basis] = (out[c.basis] ?? 0) + 1;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Recommendations: distribution and divisor from what the contributor is
// ---------------------------------------------------------------------------------------------

export interface Recommendation {
  distribution: Distribution;
  k?: number;
  input?: BudgetContributor["input"];
  why: string;
}

/**
 * Suggests how to treat a contributor from its name and category. Same rules a budget reviewer
 * would apply: stated uncertainties are normal at their k, specs and limits are rectangular,
 * mismatch and cycling are U-shaped, repeatability is Type A.
 */
export function recommend(c: Pick<BudgetContributor, "name" | "category" | "input" | "k">): Recommendation {
  const n = `${c.name} ${c.category}`.toLowerCase();
  if (c.input === "readings" || (/repeatab|reproducib|type a|scatter|std dev|standard deviation/.test(n) && !/connector|limit|spec/.test(n)))
    return { distribution: "normal", k: 1, input: c.input === "readings" ? "readings" : undefined, why: "Repeatability is Type A: a standard deviation, normal at k = 1 (divide by √n when the result is a mean of n)." };
  if (c.input === "mismatch" || /mismatch|vswr|return loss|reflection/.test(n)) return { distribution: "u-shaped", input: "mismatch", why: "Mismatch error depends on unknown phase, so it sits near its limits: U-shaped, ÷√2." };
  if (/cycling|cycles|bang.?bang|control band|on.?off control/.test(n)) return { distribution: "u-shaped", why: "A quantity cycling between limits spends most time near them: U-shaped, ÷√2." };
  if (/cert|calibration report|reported uncertainty|stated uncertainty|traceab|\bcalibration\b/.test(n) && !/drift|error|spec/.test(n))
    return { distribution: "normal", k: c.k && c.k > 0 ? c.k : 2, why: "A reported uncertainty: normal, divide by the k on the certificate (usually 2)." };
  if (/analog|scale reading|interpolat|parallax/.test(n)) return { distribution: "triangular", why: "Reading between scale marks favours the middle: triangular, ÷√6 (or rectangular if unsure)." };
  if (/resolution|digit|quantiz|display/.test(n)) return { distribution: "rectangular", why: "Resolution: half the step either way, equally likely: rectangular, half-width = step ÷ 2, ÷√3." };
  if (/thermal|expansion|temperature|cte|α/.test(n)) return { distribution: "rectangular", input: /expansion|cte|α|thermal/.test(n) ? "thermal" : undefined, why: "Temperature effects from limits (L·α·ΔT): rectangular, ÷√3." };
  if (/drift|stabil|aging|ageing/.test(n)) return { distribution: "rectangular", why: "Drift between calibrations, known only as limits: rectangular, ÷√3." };
  if (/spec|accuracy|tolerance|grade|class|linearity|hysteresis|zero|cosine|alignment|flatness|parallel|deformation|loss|connector|cal factor|noise|repeatab/.test(n))
    return { distribution: "rectangular", why: "A limit with no better information (spec, grade, alignment, linearity…): rectangular, ÷√3." };
  return { distribution: "rectangular", why: "With only limits known, GUM suggests rectangular, ÷√3." };
}

/** Starting contributor lists for common kinds of budget. */
export const BUDGET_PRESETS: { id: string; label: string; unit: string; note: string; rows: Partial<BudgetContributor>[] }[] = [
  {
    id: "dimensional",
    label: "Dimensional (length machine / gauge blocks)",
    unit: "in",
    note: "Length measured on a length machine set with gauge blocks. L is the size being measured; thermal lines use L at the point. Shown in µin. See budget UB-2 for a fully worked example.",
    rows: [
      { name: "Reference gauge block calibration", category: "Standard", input: "spec", value: "8.5µin + 1ppm", distribution: "normal", k: 2, basis: "Sourced", note: "The block certificate's uncertainty at its k.", reference: "Gauge block certificate. Divide by k: GUM 4.3.3." },
      { name: "Gauge block drift between calibrations", category: "Standard", input: "spec", value: "2µin", distribution: "rectangular", basis: "Placeholder", note: "Change between successive certificates.", reference: "GUM 4.3.7 eq. (7)." },
      { name: "Length machine scale error (MPE)", category: "Standard", input: "spec", value: "3.937µin + 0.5ppm", distribution: "rectangular", basis: "Sourced", note: "The maker's max permissible error, e.g. 0.1 µm + L/2000 µm.", reference: "Manufacturer's specification. GUM 4.3.7 eq. (7)." },
      { name: "Length machine resolution, zero and reading", category: "Standard", input: "spec", value: "0.5µin", distribution: "rectangular", sensitivity: 1.414, basis: "User", note: "Half a display step on each of two readings (√2).", reference: "GUM 4.3.7 eq. (7)." },
      { name: "Repeatability (Type A)", category: "Method", input: "readings", readings: "", meanOf: 1, distribution: "normal", k: 1, basis: "User", note: "Re-seat and re-touch a block 10 to 30 times.", reference: "GUM 4.2.2 eq. (4), 4.2.3 eq. (5)." },
      { name: "Room temperature, steel on steel comparison", category: "Environment", input: "thermal", alpha: 1e-6, deltaT: 0.83, distribution: "rectangular", basis: "Assumption", note: "Only the expansion-coefficient difference is left when both are steel and soaked.", reference: "GUM Annex H.1; GUM 4.3.7 eq. (7)." },
      { name: "Gauge to master temperature difference", category: "Environment", input: "thermal", alpha: 11.5e-6, deltaT: 0.1, distribution: "rectangular", basis: "Placeholder", note: "What's left after soaking together.", reference: "GUM Annex H.1.3.6." },
      { name: "Contact and force difference", category: "Method", input: "spec", value: "2µin", distribution: "rectangular", basis: "Placeholder" },
      { name: "Anvil flatness and parallelism", category: "Method", input: "spec", value: "2µin", distribution: "rectangular", basis: "Sourced", reference: "Manufacturer's manual; confirm with an optical flat." },
      { name: "Alignment, finding the true size", category: "Method", input: "spec", value: "1µin", distribution: "rectangular", basis: "Placeholder" },
    ],
  },
  {
    id: "rf",
    label: "RF power (sensor and meter)",
    unit: "%",
    note: "Relative budget in % of reading. dB ≈ 10·log10(1 + U/100) for power.",
    rows: [
      { name: "Sensor cal factor uncertainty (certificate)", category: "Standard", input: "spec", value: "1.2", distribution: "normal", k: 2 },
      { name: "Mismatch: source to sensor", category: "Method", input: "mismatch", gammaSource: 0.091, gammaLoad: 0.048, distribution: "u-shaped", note: "|Γ| from VSWR 1.2 and 1.1" },
      { name: "Mismatch: reference oscillator to sensor (cal)", category: "Standard", input: "mismatch", gammaSource: 0.024, gammaLoad: 0.048, distribution: "u-shaped" },
      { name: "Power meter instrumentation accuracy", category: "Standard", input: "spec", value: "0.5", distribution: "rectangular" },
      { name: "Reference oscillator power accuracy", category: "Standard", input: "spec", value: "0.9", distribution: "rectangular" },
      { name: "Zero set, zero drift and noise", category: "Standard", input: "spec", value: "0.1", distribution: "rectangular" },
      { name: "Sensor linearity", category: "Standard", input: "spec", value: "1.0", distribution: "rectangular" },
      { name: "Connector repeatability", category: "Method", input: "spec", value: "0.2", distribution: "rectangular" },
      { name: "Sensor temperature coefficient", category: "Environment", input: "spec", value: "0.3", distribution: "rectangular" },
      { name: "Repeatability", category: "Method", input: "readings", readings: "", meanOf: 1, distribution: "normal", k: 1 },
    ],
  },
  {
    id: "dcv",
    label: "Electrical (DC voltage with a calibrator)",
    unit: "V",
    note: "Calibrator output measured by the unit; specs with %rdg terms are worked out at each end of the range.",
    rows: [
      { name: "Calibrator accuracy (1-year spec)", category: "Standard", input: "spec", value: "0.0007%rdg + 0.000004", distribution: "rectangular" },
      { name: "Calibrator certificate uncertainty", category: "Standard", input: "spec", value: "0.0002%rdg", distribution: "normal", k: 2 },
      { name: "Thermal EMF in leads", category: "Method", input: "spec", value: "0.0000005", distribution: "rectangular" },
      { name: "Temperature coefficient outside 18–28 °C", category: "Environment", input: "spec", value: "0.0001%rdg", distribution: "rectangular" },
      { name: "Repeatability", category: "Method", input: "readings", readings: "", meanOf: 1, distribution: "normal", k: 1 },
    ],
  },
  {
    id: "pressure",
    label: "Pressure (reference gauge or deadweight)",
    unit: "psi",
    note: "",
    rows: [
      { name: "Reference certificate uncertainty", category: "Standard", input: "spec", value: "0.015%rdg", distribution: "normal", k: 2 },
      { name: "Reference drift", category: "Standard", input: "spec", value: "0.01%rdg", distribution: "rectangular" },
      { name: "Reference resolution", category: "Standard", input: "spec", value: "0.0005", distribution: "rectangular" },
      { name: "Head height correction", category: "Method", input: "spec", value: "0.002", distribution: "rectangular" },
      { name: "Hysteresis", category: "Method", input: "spec", value: "0.01%rdg", distribution: "rectangular" },
      { name: "Repeatability", category: "Method", input: "readings", readings: "", meanOf: 1, distribution: "normal", k: 1 },
    ],
  },
  {
    id: "torque",
    label: "Torque (transducer system)",
    unit: "%",
    note: "Relative budget in % of reading.",
    rows: [
      { name: "Transducer certificate uncertainty", category: "Standard", input: "spec", value: "0.1", distribution: "normal", k: 2 },
      { name: "Transducer drift", category: "Standard", input: "spec", value: "0.05", distribution: "rectangular" },
      { name: "Indicator resolution", category: "Standard", input: "spec", value: "0.025", distribution: "rectangular" },
      { name: "Fixture alignment / side load", category: "Method", input: "spec", value: "0.1", distribution: "rectangular" },
      { name: "Reproducibility (operators)", category: "Method", input: "readings", readings: "", meanOf: 1, distribution: "normal", k: 1 },
    ],
  },
];
