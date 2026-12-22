import { CalibrationAsset, CalStatus } from "../types/metrology";
import { addMonths, daysBetween, todayLocal } from "./dates";

/** Default "due soon" window in days. The real value comes from Settings (D8). */
export const DUE_SOON_DAYS = 30;

/**
 * The one shared status rule (C2). Works an asset's calibration status out from its data,
 * so it follows the calendar on its own. In order:
 *   not Active lifecycle        -> Inactive
 *   no calibration required     -> No Cal Required
 *   flagged for review          -> Needs Review
 *   last calibration failed     -> Out of Tolerance
 *   calibrate before use        -> Calibrate Before Use
 *   no due date / due passed    -> Overdue
 *   due within the window       -> Due Soon
 *   otherwise                   -> In Tolerance
 */
export function deriveStatus(
  asset: Pick<
    CalibrationAsset,
    "lifecycle" | "calRequirement" | "needsReview" | "lastResult" | "dueDate"
  > & { sealedSince?: string },
  today: string = todayLocal(),
  dueSoonDays: number = DUE_SOON_DAYS,
  /** Last day a gauge sealed on a date stays good while sealed (from the "Sealed gauge time" setting). */
  sealedUntil?: (sealedSince: string) => string
): CalStatus {
  if (asset.lifecycle !== "Active") return "Inactive";
  if (asset.calRequirement === "No calibration required") return "No Cal Required";
  if (asset.needsReview) return "Needs Review";
  if (asset.lastResult === "Fail") return "Out of Tolerance";
  // Sealed: no due date runs until it's opened, but a seal kept too long comes due.
  if (asset.sealedSince) {
    const limit = sealedUntil?.(asset.sealedSince);
    if (!limit) return "Sealed";
    const left = daysBetween(today, limit);
    if (left === null || left < 0) return "Overdue";
    return left <= dueSoonDays ? "Due Soon" : "Sealed";
  }
  if (asset.calRequirement === "Calibrate before use") return "Calibrate Before Use";
  if (!asset.dueDate) return "Overdue";
  const days = daysBetween(today, asset.dueDate);
  if (days === null || days < 0) return "Overdue";
  if (days <= dueSoonDays) return "Due Soon";
  return "In Tolerance";
}

/**
 * Why a standard can't be used in a run right now (G2 step 4), or null if it can.
 */
export function standardBlockReason(
  standard: Pick<CalibrationAsset, "lifecycle" | "custody" | "isStandard"> & { status: CalStatus }
): string | null {
  if (!standard.isStandard) return "not marked as a standard";
  if (standard.lifecycle !== "Active") return "inactive";
  if (standard.custody === "At contractor") return "out at a contractor";
  switch (standard.status) {
    case "Overdue":
      return "overdue";
    case "Out of Tolerance":
      return "failed its last calibration";
    case "Needs Review":
      return "needs review";
    case "Inactive":
      return "inactive";
    default:
      return null;
  }
}

/** The last day a gauge sealed on `sealedSince` may stay sealed before it's due. */
export function sealedLimit(sealedSince: string, amount: number, unit: "days" | "weeks" | "months" | "years"): string {
  if (!(amount > 0)) return "9999-12-31";
  if (unit === "days") return addDays(sealedSince, amount);
  if (unit === "weeks") return addDays(sealedSince, amount * 7);
  return addMonths(sealedSince, unit === "years" ? amount * 12 : amount);
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}
