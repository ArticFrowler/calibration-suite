/**
 * The boxes the Overview can show. Settings picks which ones everyone sees (and can give a role
 * its own set); a box whose data the role can't use is never shown to it.
 */
import type { AppSettings, Permission } from "../types/metrology";
import type { DbState } from "../data/store";
import { can, roleOf } from "../data/permissions";

export interface OverviewBox {
  id: string;
  label: string;
  /** Any one of these lets a role see it. */
  needs?: Permission[];
  /** A list below the counts rather than a count. */
  list?: boolean;
}

export const OVERVIEW_BOXES: OverviewBox[] = [
  { id: "active", label: "Active assets" },
  { id: "overdue", label: "Overdue" },
  { id: "dueSoon", label: "Due soon" },
  { id: "oot", label: "Out of tolerance" },
  { id: "unplanned", label: "Due, nothing planned", needs: ["workorders", "calibrate"] },
  { id: "review", label: "Needs review", needs: ["review"] },
  { id: "atContractor", label: "At contractors" },
  { id: "compliance", label: "In compliance" },
  { id: "nextPlanned", label: "Next planned day", needs: ["workorders", "calibrate"] },
  { id: "checkedOut", label: "Checked out" },
  { id: "invoicesApprove", label: "Invoices to approve", needs: ["purchasing"] },
  { id: "invoicesDue", label: "Invoices due", needs: ["purchasing"] },
  { id: "spend", label: "Spend this month", needs: ["purchasing"] },
  { id: "tables", label: "Uncertainty tables", needs: ["library"] },
  { id: "needsAttention", label: "Needs attention (list)", list: true },
  { id: "recent", label: "Recent calibrations (list)", list: true },
];

export const allowed = (db: Pick<DbState, "users" | "roles" | "currentUserId">, b: OverviewBox) => !b.needs || b.needs.some((p) => can(db, p));

/** The boxes this user sees, in order: their role's list, else the lab's; then only what their role can use. */
export function visibleBoxes(db: Pick<DbState, "users" | "roles" | "currentUserId" | "settings">, settings: Pick<AppSettings, "overviewBoxes" | "overviewByRole"> = db.settings): OverviewBox[] {
  const role = roleOf(db, db.currentUserId);
  const chosen = settings.overviewByRole?.[role.id] ?? settings.overviewBoxes ?? OVERVIEW_BOXES.map((b) => b.id);
  return chosen.map((id) => OVERVIEW_BOXES.find((b) => b.id === id)).filter((b): b is OverviewBox => !!b && allowed(db, b));
}
