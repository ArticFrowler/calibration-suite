/**
 * Reading the audit log (D6 step 12, I10): which entries are about an asset, search text, and export.
 * The log itself is append-only; nothing here changes it.
 */
import { AuditRevision } from "../types/metrology";
import { DbState } from "./store";
import { toCsv } from "../utils/csv";

/** The kinds of entry the Audit page can open (the rest show as plain text). */
export const OPENABLE_TYPES = new Set<string>([
  "Asset",
  "Calibration Record",
  "Calibration Draft",
  "Work Order",
  "Send-out",
  "Contractor",
  "Organization",
  "Sheet Template",
  "Uncertainty Table",
  "Uncertainty Budget",
  "Procedure",
  "Settings",
  "Location",
  "Department",
  "Person",
  "Taxonomy",
  "Accreditation",
]);

const mentions = (e: AuditRevision, id: string) => {
  const re = new RegExp(`(^|[^A-Za-z0-9-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9])`);
  return e.changes.some((c) => re.test(`${c.field} ${c.oldValue} ${c.newValue}`));
};

/**
 * Whether an entry is about an asset: the asset itself, its calibration records and drafts, its
 * uncertainty table, and work orders and send-outs it's on.
 */
export function auditAboutAsset(db: DbState, e: AuditRevision, assetId: string): boolean {
  switch (e.entityType) {
    case "Asset":
    case "Uncertainty Table":
      return e.entityId === assetId;
    case "Uncertainty Budget":
      return db.uncertaintyBudgets.find((b) => b.id === e.entityId)?.standardAssetId === assetId;
    case "Calibration Record": {
      const r = db.records.find((x) => x.recordId === e.entityId);
      return r ? r.assetId === assetId : e.entityName.startsWith(`${assetId} `);
    }
    case "Calibration Draft": {
      const d = db.drafts.find((x) => x.id === e.entityId);
      return d ? d.assetId === assetId : e.entityName.startsWith(`${assetId} `);
    }
    case "Work Order": {
      const w = db.workOrders.find((x) => x.id === e.entityId);
      return Boolean(w?.lines.some((l) => l.assetId === assetId)) || mentions(e, assetId);
    }
    case "Send-out": {
      const so = db.sendOuts.find((x) => x.id === e.entityId);
      return Boolean(so?.lines.some((l) => l.assetId === assetId)) || mentions(e, assetId);
    }
    default:
      return false;
  }
}

/** Everything searchable in an entry, lower case. */
export function auditSearchText(e: AuditRevision): string {
  return [e.entityType, e.entityId, e.entityName, e.action, e.actor, e.timestamp, ...e.changes.flatMap((c) => [c.field, c.oldValue, c.newValue])]
    .join(" ")
    .toLowerCase();
}

/** One CSV row per changed field (an entry with no fields gets one row). */
export function auditCsv(entries: AuditRevision[]): string {
  const rows = entries.flatMap((e) => {
    const base = [e.timestamp, e.actor, e.entityType, e.entityId, e.entityName, e.action, e.revisionNumber];
    return e.changes.length ? e.changes.map((c) => [...base, c.field, c.oldValue, c.newValue]) : [[...base, "", "", ""]];
  });
  return toCsv(["Time", "User", "Type", "ID", "Name", "Action", "Revision", "Field", "Old value", "New value"], rows);
}
