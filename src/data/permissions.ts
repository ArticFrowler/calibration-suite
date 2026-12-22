/**
 * Who can change what, and who sees which gauges.
 *
 * Every user has a role. A role is a set of permissions (what its users can change) and a data
 * scope (which assets they see: all, their department's, or only their own). Everything tied to
 * an asset (records, drafts, send-out and work-order lines, notes, files, history) follows the
 * asset, so a scoped user never sees another department's gauges anywhere in the app.
 *
 * The data layer checks permissions on every change (./api.ts), and the screens read a scoped
 * copy of the data (useDb), so hiding a button is only a convenience, never the safeguard.
 */
import type { CalibrationAsset, DataScope, Permission, Role, User } from "../types/metrology";
import type { DbState } from "./store";

export const PERMISSIONS: { id: Permission; label: string; help: string }[] = [
  { id: "assets.edit", label: "Edit assets", help: "Add, change, import, retire and extend assets; attach files." },
  { id: "calibrate", label: "Calibrate", help: "Run calibrations and save drafts." },
  { id: "review", label: "Review and correct records", help: "Approve flagged calibrations, reopen records to correct them, and void ones entered in error." },
  { id: "sendouts", label: "Send-outs and contractors", help: "Contractors, send-outs and receiving them back." },
  { id: "workorders", label: "Work orders", help: "Plan, change and cancel work orders." },
  { id: "purchasing", label: "Purchasing", help: "Purchase orders and invoices." },
  { id: "library", label: "Templates and uncertainty", help: "Sheet templates, procedures, disciplines, uncertainty tables and budgets." },
  { id: "lists", label: "Lists", help: "Departments, people, locations and accreditations." },
  { id: "extend", label: "Extend due dates", help: "Push a gauge's due date out once per calibration, with a reason." },
  { id: "notices", label: "Email due notices", help: "Send each department the list of its gauges that are overdue or coming due." },
  { id: "loans", label: "Check out and in", help: "Lend gauges to people and take them back." },
  { id: "audit", label: "See audit history", help: "The Audit History tab." },
  { id: "settings", label: "Settings", help: "Lab-wide settings, company details and logo." },
  { id: "connections", label: "Connections and API", help: "Other databases, spreadsheets, sync feeds and API keys." },
  { id: "backups", label: "Backups", help: "Take backups and restore them." },
  { id: "users", label: "Users and roles", help: "Add users, set passwords, and change roles. Give this one sparingly." },
];

export const ALL_PERMISSIONS: Permission[] = PERMISSIONS.map((p) => p.id);

export const SCOPES: { id: DataScope; label: string; help: string }[] = [
  { id: "all", label: "All assets", help: "Sees every asset." },
  { id: "department", label: "Their department", help: "Sees assets in the user's department." },
  { id: "mine", label: "Assigned to them", help: "Sees assets owned by the user's linked person." },
];

/**
 * Permissions added after a database was made, and which existing roles get them: roles that
 * could already do the nearest thing. Each role is offered each one once, so taking it away sticks.
 */
const ADDED_LATER: { id: Permission; to: (r: Role) => boolean }[] = [
  { id: "extend", to: (r) => r.permissions.includes("users") || r.permissions.includes("assets.edit") },
  { id: "notices", to: (r) => r.permissions.includes("users") || r.permissions.includes("workorders") },
];

/** Gives older roles the permissions added since (see ADDED_LATER). */
export function withLaterPermissions(r: Role): Role {
  const offered = new Set(r.offered ?? []);
  const missing = ADDED_LATER.filter((p) => !offered.has(p.id));
  if (!missing.length) return r;
  const add = missing.filter((p) => p.to(r) && !r.permissions.includes(p.id)).map((p) => p.id);
  return { ...r, permissions: [...r.permissions, ...add], offered: [...offered, ...missing.map((p) => p.id)] };
}

/** Older databases had three fixed roles; they map onto the starting roles. */
const LEGACY_ROLE: Record<string, string> = { Manager: "ROLE-1", Technician: "ROLE-2", Viewer: "ROLE-3" };

/** A role no one can use: what a user with a missing or inactive role gets. */
const NO_ACCESS: Role = {
  id: "",
  name: "No access",
  permissions: [],
  scope: "mine",
  active: false,
  version: 0,
  createdAt: "",
  createdBy: "",
  updatedAt: "",
  updatedBy: "",
};

export function roleIdOf(u: Pick<User, "roleId" | "role"> | undefined): string {
  if (!u) return "";
  return u.roleId || (u.role ? LEGACY_ROLE[u.role] ?? "" : "");
}

export function roleOf(db: Pick<DbState, "users" | "roles">, userId: string): Role {
  const u = db.users.find((x) => x.id === userId);
  const r = db.roles.find((x) => x.id === roleIdOf(u));
  return r && r.active && u?.active !== false ? r : NO_ACCESS;
}

export function can(db: Pick<DbState, "users" | "roles" | "currentUserId">, perm: Permission, userId = db.currentUserId): boolean {
  return roleOf(db, userId).permissions.includes(perm);
}

/** The department a user's scope uses: their own, else their linked person's. */
export function userDepartment(db: Pick<DbState, "users" | "people">, userId: string): string | undefined {
  const u = db.users.find((x) => x.id === userId);
  if (!u) return undefined;
  return u.departmentId || db.people.find((p) => p.id === u.personId)?.departmentId;
}

/** Can this user see this asset? */
export function canSeeAsset(
  db: Pick<DbState, "users" | "roles" | "people">,
  asset: Pick<CalibrationAsset, "departmentId" | "ownerPersonId">,
  userId: string
): boolean {
  const scope = roleOf(db, userId).scope;
  if (scope === "all") return true;
  if (scope === "department") {
    const dep = userDepartment(db, userId);
    return !!dep && asset.departmentId === dep;
  }
  const person = db.users.find((u) => u.id === userId)?.personId;
  return !!person && asset.ownerPersonId === person;
}

/** A sentence for the screens: what this user sees. */
export function scopeSummary(db: DbState, userId = db.currentUserId): string {
  const scope = roleOf(db, userId).scope;
  if (scope === "all") return "All assets";
  if (scope === "department") {
    const dep = db.departments.find((d) => d.id === userDepartment(db, userId));
    return dep ? `${dep.name} assets only` : "No department set: no assets";
  }
  const u = db.users.find((x) => x.id === userId);
  return u?.personId ? "Assets assigned to them only" : "No linked person: no assets";
}

// ---------------------------------------------------------------------------------------------
// The scoped copy of the data the screens read
// ---------------------------------------------------------------------------------------------

let lastIn: DbState | null = null;
let lastOut: DbState | null = null;

/**
 * The data as the current user may see it. Users who see all assets get the very same object;
 * otherwise a filtered copy, worked out once per change.
 */
export function scopedState(db: DbState): DbState {
  if (db === lastIn && lastOut) return lastOut;
  lastIn = db;
  lastOut = filterState(db, db.currentUserId);
  return lastOut;
}

export function filterState(db: DbState, userId: string): DbState {
  if (roleOf(db, userId).scope === "all") return db;
  const seen = new Set(db.assets.filter((a) => canSeeAsset(db, a, userId)).map((a) => a.id));
  const records = db.records.filter((r) => seen.has(r.assetId));
  const recordIds = new Set(records.map((r) => r.recordId));
  const workOrders = db.workOrders
    .map((w) => ({ w, lines: w.lines.filter((l) => seen.has(l.assetId)) }))
    .filter((x) => x.lines.length)
    .map((x) => (x.lines.length === x.w.lines.length ? x.w : { ...x.w, lines: x.lines }));
  const sendOuts = db.sendOuts
    .map((s) => ({ s, lines: s.lines.filter((l) => seen.has(l.assetId)) }))
    .filter((x) => x.lines.length)
    .map((x) => (x.lines.length === x.s.lines.length ? x.s : { ...x.s, lines: x.lines }));
  const hiddenOwners = new Set(["Send-out", "Work Order", "Purchase Order", "Invoice", "Calibration Draft"]);
  const owned = (o: { type: string; id: string }) =>
    o.type === "Asset" ? seen.has(o.id) : o.type === "Calibration Record" ? recordIds.has(o.id) : !hiddenOwners.has(o.type);
  return {
    ...db,
    assets: db.assets.filter((a) => seen.has(a.id)),
    records,
    drafts: db.drafts.filter((d) => seen.has(d.assetId)),
    workOrders,
    sendOuts,
    // Buying and money aren't for scoped users.
    purchaseOrders: [],
    invoices: [],
    checkOuts: db.checkOuts.filter((c) => seen.has(c.assetId)),
    assetEvents: db.assetEvents.filter((e) => seen.has(e.assetId)),
    intervalChanges: db.intervalChanges.filter((e) => seen.has(e.assetId)),
    attachments: db.attachments.filter((a) => owned(a.owner)),
    notes: db.notes.filter((n) => owned(n.owner)),
    auditLog: db.auditLog.filter((e) => owned({ type: e.entityType, id: e.entityId })),
    devices: db.devices.filter((d) => !d.assetId || seen.has(d.assetId)),
    syncLinks: [],
  };
}

/** Which tabs a role needs at least one of these permissions for. Tabs not listed are open to everyone. */
export const TAB_NEEDS: Record<string, Permission[]> = {
  review: ["review"],
  organizations: ["sendouts"],
  templates: ["library", "calibrate"],
  uncertainty: ["library"],
  audit: ["audit"],
  purchasing: ["purchasing"],
  connections: ["connections"],
};

export function canOpenTab(db: Pick<DbState, "users" | "roles" | "currentUserId">, tab: string): boolean {
  const need = TAB_NEEDS[tab];
  return !need || need.some((p) => can(db, p));
}
