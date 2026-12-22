/**
 * The Needs Review list: calibration records waiting for someone to look at them.
 *
 * Three reasons, each cleared by a review with a note (who, when, what was checked):
 *  - Flagged readings: a point's probability of conformance fell below the Needs review level (D9).
 *  - Out of tolerance: the item was found out of tolerance, or failed. Someone records the outcome
 *    (what was done about work measured with it) (D12 "Out of tolerance").
 *  - Used a failed standard (G9): a standard was found out of tolerance, so every record that used
 *    it since its last good calibration is listed, because those readings may be off too.
 */
import { stdsOfPoint } from "../utils/standards";
import { CalibrationRecord, ReviewKind, TestPoint } from "../types/metrology";
import { DbState } from "./store";

export interface ReviewItem {
  /** Unique per record + reason (+ failed standard record). */
  key: string;
  kind: ReviewKind;
  record: CalibrationRecord;
  /** For "Used a failed standard". */
  standardId?: string;
  standardRecord?: CalibrationRecord;
  /** One-line reasons, e.g. "150 psi: PoC 58.3%". */
  details: string[];
}

const pct = (p: number | undefined) => (p === undefined ? "" : `${(p * 100).toFixed(1)}%`);
/** "150 psi", or "DCV 10 V" when the row's label doesn't already carry the value. */
const pointName = (p: TestPoint) => {
  const label = p.parameter || p.sectionName;
  return /\d/.test(label) || p.nominal === undefined ? label : `${label} ${p.nominal} ${p.unit}`.trim();
};

export function isFailedAsFound(r: CalibrationRecord): boolean {
  return r.asFoundStatus === "Out of Tolerance" || r.overallStatus === "Fail";
}

function reviewed(r: CalibrationRecord, kind: ReviewKind, standardRecordId?: string): boolean {
  return Boolean(r.reviews?.some((v) => v.kind === kind && (kind !== "Used a failed standard" || v.standardRecordId === standardRecordId)));
}

const byNewest = (a: CalibrationRecord, b: CalibrationRecord) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt);

/**
 * Records that used a standard while it may have been off: from the standard's last good
 * calibration before the failed one, up to the failed one (G9).
 */
export function impactedRecords(db: DbState, failed: CalibrationRecord): CalibrationRecord[] {
  const standardId = failed.assetId;
  const earlier = db.records
    .filter((r) => r.active && r.assetId === standardId && (r.date + r.createdAt).localeCompare(failed.date + failed.createdAt) < 0)
    .sort(byNewest)[0];
  const from = earlier?.date ?? "";
  return db.records.filter(
    (r) =>
      r.active &&
      r.recordId !== failed.recordId &&
      r.assetId !== standardId &&
      r.date >= from &&
      r.date <= failed.date &&
      r.testPoints.some((p) => stdsOfPoint(p).includes(standardId))
  );
}

/** Everything waiting for review, newest first. With `includeDone`, reviewed ones come back too. */
export function reviewItems(db: DbState, includeDone = false): (ReviewItem & { done?: boolean })[] {
  const out: (ReviewItem & { done?: boolean })[] = [];
  const active = db.records.filter((r) => r.active);

  for (const r of active) {
    // Flagged readings. Records reviewed before the reviews list existed only have reviewedAt.
    const flagged = r.testPoints.filter((p) => p.flagFound === "Needs review" || p.flagLeft === "Needs review");
    const flagDone = !r.needsReview && (reviewed(r, "Flagged readings") || Boolean(r.reviewedAt));
    if ((r.needsReview || (includeDone && flagDone && flagged.length)) && (includeDone || !flagDone)) {
      out.push({
        key: `${r.recordId}:flags`,
        kind: "Flagged readings",
        record: r,
        done: flagDone,
        details: flagged.map((p) => {
          const which = p.flagLeft === "Needs review" ? "as left" : "as found";
          const poc = p.flagLeft === "Needs review" ? p.poc : p.pocFound;
          return `${pointName(p)}: ${which} ${p.flagLeft === "Needs review" ? p.asLeft : p.asFound}, PoC ${pct(poc)}`;
        }),
      });
    }

    if (isFailedAsFound(r)) {
      const done = reviewed(r, "Out of tolerance");
      if (includeDone || !done) {
        const bad = r.testPoints.filter((p) => p.asFoundResult === "Fail" || p.asLeftResult === "Fail");
        out.push({
          key: `${r.recordId}:oot`,
          kind: "Out of tolerance",
          record: r,
          done,
          details: bad.length
            ? bad.map((p) => {
                const lim = p.lowLimit !== undefined && p.highLimit !== undefined ? ` (limits ${p.lowLimit} to ${p.highLimit})` : "";
                return `${pointName(p)}: ${p.asFoundResult === "Fail" ? `as found ${p.asFound}` : `as left ${p.asLeft}`}${lim}`;
              })
            : [`${r.overallStatus}${r.asFoundStatus ? `, as found ${r.asFoundStatus.toLowerCase()}` : ""}`],
        });
      }

      // G9: this item is a standard others were calibrated with.
      for (const hit of impactedRecords(db, r)) {
        const done2 = reviewed(hit, "Used a failed standard", r.recordId);
        if (!includeDone && done2) continue;
        const pts = hit.testPoints.filter((p) => stdsOfPoint(p).includes(r.assetId));
        out.push({
          key: `${hit.recordId}:std:${r.recordId}`,
          kind: "Used a failed standard",
          record: hit,
          standardId: r.assetId,
          standardRecord: r,
          done: done2,
          details: [
            `${r.assetId} ${r.assetName} was used on ${pts.length} point${pts.length === 1 ? "" : "s"}, then found out of tolerance on ${r.date} (${r.certNumber})`,
          ],
        });
      }
    }
  }
  return out.sort((a, b) => byNewest(a.record, b.record) || a.key.localeCompare(b.key));
}

export function openReviewCount(db: DbState): number {
  return reviewItems(db).length;
}
