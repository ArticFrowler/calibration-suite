import type { DbState } from "../data/store";
import type { CalibrationAsset, CalibrationSheetTemplate, StandardNeed } from "../types/metrology";

/**
 * A sheet says which kinds of standard it needs (a type, maybe a subtype, maybe an accuracy),
 * not one asset. These helpers find the standards that fit each need.
 */

/** The sheet's needs; an older sheet with one recommended standard gets that standard's kind. */
export function needsOf(db: Pick<DbState, "assets">, t: Pick<CalibrationSheetTemplate, "standardNeeds" | "recommendedStandardId"> | undefined): StandardNeed[] {
  if (!t) return [];
  if (t.standardNeeds?.length) return t.standardNeeds;
  const a = t.recommendedStandardId ? db.assets.find((x) => x.id === t.recommendedStandardId) : undefined;
  return a ? [{ id: `legacy-${a.id}`, typeId: a.typeId, subtypeId: a.subtypeId }] : [];
}

export function needLabel(db: Pick<DbState, "taxonomy">, n: Pick<StandardNeed, "typeId" | "subtypeId">): string {
  const type = db.taxonomy.find((t) => t.id === n.typeId);
  const sub = type?.subtypes.find((s) => s.id === n.subtypeId);
  return sub ? sub.name : `Any ${type?.name ?? "standard"}`;
}

export function fitsNeed(a: Pick<CalibrationAsset, "typeId" | "subtypeId">, n: Pick<StandardNeed, "typeId" | "subtypeId">): boolean {
  return a.typeId === n.typeId && (!n.subtypeId || a.subtypeId === n.subtypeId);
}

/** Active standards that fit a need. */
export function standardsForNeed<T extends Pick<CalibrationAsset, "id" | "typeId" | "subtypeId" | "isStandard" | "lifecycle">>(assets: T[], n: StandardNeed, excludeId?: string): T[] {
  return assets.filter((a) => a.isStandard && a.lifecycle === "Active" && a.id !== excludeId && fitsNeed(a, n));
}

/** True when this standard fits one of the sheet's needs. */
export function sheetUsesStandard(db: Pick<DbState, "assets">, t: CalibrationSheetTemplate, standard: Pick<CalibrationAsset, "id" | "typeId" | "subtypeId">): boolean {
  return t.recommendedStandardId === standard.id || needsOf(db, t).some((n) => fitsNeed(standard, n));
}

/** Every standard a recorded point was measured with (old records have just one). */
export function stdsOfPoint(p: { referenceAssetId?: string; referenceAssetIds?: string[] }): string[] {
  if (p.referenceAssetIds?.length) return p.referenceAssetIds;
  return p.referenceAssetId ? [p.referenceAssetId] : [];
}

/** Two lists of standards are the same set. */
export function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}
