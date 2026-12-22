/**
 * Uncertainty math (D9, D10).
 *
 * CPU  = calibration process uncertainty: the standards and method only. Comes from the
 *        standard's uncertainty table (locked) or is typed when there's no covering entry.
 * MU   = measurement uncertainty of the reported reading: CPU combined with the unit's resolution.
 *          u_cpu = CPU / k_cpu
 *          u_res = (resolution / 2) / √3          (rectangular distribution, half the step)
 *          MU    = k × √(u_cpu² + u_res²)          (k = 2)
 *        Matches the MU section of the reworked budget workbooks.
 * TUR  = stays on CPU, like the workbooks' 4:1 check: tolerance span / (2 × CPU) = T / CPU for ±T.
 * PoC  = uses MU: chance the true value is inside the limits, normal curve centred on the reading
 *        with spread u = MU / k.
 */

import { CalibrationAsset, UncertaintyEntry, UncertaintyTable } from "../types/metrology";
import { evaluateToleranceFormula, unitScale } from "./metrologyMath";
import { evaluateBudget } from "./budget";

/** Standard uncertainty from a resolution step (rectangular, half-width = step / 2). */
export function resolutionStdUncertainty(resolution: number): number {
  return Math.abs(resolution) / 2 / Math.sqrt(3);
}

/**
 * MU at coverage factor k. Returns undefined when there's no CPU: a point with no CPU has
 * "no uncertainty" and is plain pass/fail (D10).
 */
export function computeMU(
  cpu: number | undefined,
  cpuK: number,
  resolution: number | undefined,
  k = 2,
  uut?: { readout?: "digital" | "analog"; extra?: number[] }
): number | undefined {
  if (cpu === undefined || !Number.isFinite(cpu) || cpu < 0 || !(cpuK > 0)) return undefined;
  const uCpu = cpu / cpuK;
  // A digital display: ±½ digit, rectangular. An analog scale read by eye: ±½ division, triangular.
  const uRes = resolution ? (uut?.readout === "analog" ? resolution / 2 / Math.sqrt(6) : resolutionStdUncertainty(resolution)) : 0;
  const extra = (uut?.extra ?? []).reduce((s, u) => s + u * u, 0);
  return k * Math.sqrt(uCpu * uCpu + uRes * uRes + extra);
}

/**
 * TUR on CPU: tolerance span ÷ (2 × CPU). For ±T the span is 2T, so TUR = T / CPU; for a
 * one-way tolerance (plus only or minus only) the span is T. Undefined when CPU is missing or zero.
 */
export function computeTUR(tolerancePlusMinus: number, cpu: number | undefined, direction: "±" | "+" | "-" = "±"): number | undefined {
  if (cpu === undefined || !(cpu > 0)) return undefined;
  const span = Math.abs(tolerancePlusMinus) * (direction === "±" ? 2 : 1);
  return span / (2 * cpu);
}

/** Standard normal cumulative distribution (Abramowitz & Stegun 7.1.26, error < 1.5e-7). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * (Math.abs(z) / Math.SQRT2));
  const poly =
    t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}


/**
 * PoC between a low and a high limit: the share of a normal curve centred on the reading, with
 * spread u = MU / k, that falls inside the limits. Works for one-way tolerances too, since those
 * are just limits with nominal on one side.
 */
export function pocBetween(reading: number, low: number, high: number, mu: number | undefined, k = 2): number | undefined {
  if (mu === undefined || !(mu > 0) || !(k > 0)) return undefined;
  const u = mu / k;
  return normalCdf((high - reading) / u) - normalCdf((low - reading) / u);
}

/**
 * Resolution for one point, in the point's unit: the template row's override if set,
 * otherwise the asset's resolution converted to the point's unit.
 * Returns an error message when the asset's resolution unit can't be converted.
 */
export function resolutionForPoint(
  asset: Pick<CalibrationAsset, "resolution"> | undefined,
  rowResolution: number | undefined,
  pointUnit: string
): { value?: number; error?: string } {
  if (rowResolution !== undefined && rowResolution > 0) return { value: rowResolution };
  const res = asset?.resolution;
  if (!res || !(res.value > 0)) return {};
  const scale = unitScale(res.unit, pointUnit);
  if (scale === null) {
    return { error: `Asset resolution is in ${res.unit}, point is in ${pointUnit}` };
  }
  return { value: res.value * scale };
}

/** The active table for a standard (latest version), if any. */
export function activeTableFor(
  tables: UncertaintyTable[],
  standardAssetId: string | undefined
): UncertaintyTable | undefined {
  if (!standardAssetId) return undefined;
  return tables
    .filter((t) => t.active && t.standardAssetId === standardAssetId)
    .sort((a, b) => b.tableVersion - a.tableVersion)[0];
}

export interface CoveringEntry {
  table: UncertaintyTable;
  entry: UncertaintyEntry;
  /** Expanded CPU at the point's nominal, in the point's unit. */
  cpu: number;
  /** k of the CPU (a live entry's own k at this point). */
  k?: number;
  /** A live entry's inputs as used at this point. */
  inputs?: Record<string, number>;
}

/**
 * Finds the entry in a standard's table that covers a point: same function (sheet section name,
 * case-insensitive), unit convertible, and nominal inside the entry's range.
 * Returns the CPU worked out at the nominal, converted to the point's unit.
 */
export function findCoveringEntry(
  table: UncertaintyTable | undefined,
  functionName: string,
  nominal: number,
  pointUnit: string,
  /** The other standards used with the table's standard. Blank = it alone. */
  usedWith: string[] = [],
  /** Inputs the run gives a live (modular) entry: sheet row values by tag, the thread designation. */
  given: Record<string, number | undefined> = {}
): CoveringEntry | { error: string } | undefined {
  if (!table) return undefined;
  const fn = functionName.trim().toLowerCase();
  for (const entry of table.entries) {
    if (!entry.active || entry.functionName.trim().toLowerCase() !== fn) continue;
    // An entry for a combination only fits that exact combination, and a plain entry only fits alone.
    const withSet = entry.withStandards ?? [];
    if (withSet.length !== usedWith.length || !usedWith.every((x) => withSet.includes(x))) continue;
    const toEntry = unitScale(pointUnit, entry.unit);
    if (toEntry === null) continue;
    const nominalInEntryUnit = nominal * toEntry;
    const lo = Math.min(entry.rangeLow, entry.rangeHigh);
    const hi = Math.max(entry.rangeLow, entry.rangeHigh);
    if (nominalInEntryUnit < lo || nominalInEntryUnit > hi) continue;
    if (entry.liveBudget) {
      const r = evaluateBudget(entry.liveBudget, nominalInEntryUnit, given);
      if (r.errors.length) return { error: `CPU from ${entry.liveBudget.id}: ${r.errors[0]}` };
      const used = Object.fromEntries(Object.entries(r.inputs ?? {}).filter(([k]) => k !== "L"));
      return { table, entry, cpu: r.U / toEntry, k: Number(r.k.toFixed(2)), inputs: used };
    }
    const ev = evaluateToleranceFormula(entry.cpuSpec, nominalInEntryUnit, hi, entry.unit);
    if (ev.error) return { error: `Uncertainty table entry can't be read: ${ev.error}` };
    return { table, entry, cpu: ev.value / toEntry };
  }
  return undefined;
}
