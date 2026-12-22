/**
 * The mock data layer's API (C1).
 *
 * Each function is named like the Rust command it will become, takes plain objects, and returns a
 * Promise, so screens already work the way they will with `invoke(...)`. Rules live here, not in
 * screens (C2): every save stamps who/when, raises the version, and writes its own audit entry,
 * and each chain (certify, assign, deactivate…) is one function so no screen can forget a step.
 */
import { needLabel, sameSet } from "../utils/standards";
import { addDays as addDaysPlan, lineDate, normalizeWoDays } from "../utils/planning";
import {
  Accreditation,
  Alert,
  ApiKey,
  CalendarEvent,
  LabelDesign,
  AssetEvent,
  AssetEventKind,
  CheckOut,
  Permission,
  Role,
  DataScope,
  Invoice,
  InvoiceStatus,
  PoLine,
  PoLineKind,
  PurchaseOrder,
  AppSettings,
  DueDateStyle,
  IntervalChange,
  SendOut,
  WorkOrder,
  WorkOrderLine,
  RecordReview,
  ReviewKind,
  Department,
  EntityType,
  Person,
  User,
  AssetDocument,
  Attachment,
  AttachmentKind,
  AuditChange,
  AuditRevision,
  CalibrationAsset,
  ExternalConnection,
  SyncFeed,
  SyncLink,
  CalibrationDraft,
  CalibrationRecord,
  CalibrationSheetTemplate,
  Contractor,
  EntityRef,
  EquipmentType,
  LifecycleStatus,
  Meta,
  Note,
  Procedure,
  RunSession,
  UncertaintyEntry,
  UncertaintyTable,
  StandardNeed,
  UncertaintyBudget,
} from "../types/metrology";
import { formatLocalDateTime, isIsoDate, nextDueDate, roundDueDateEarlier, todayLocal } from "../utils/dates";
import { makeCertNumber, newId, nextSequentialId } from "../utils/ids";
import { DbState, getState, update } from "./store";
import { ALL_PERMISSIONS, PERMISSIONS, can, canSeeAsset, roleOf } from "./permissions";
import { checkPassword, hasPassword, passwordProblem, storePassword } from "./auth";
import { putFile } from "./files";
import { INVOICE_NEXT, dueDateFromTerms, formatMoney, poOrderedCents, poStatusFromLines } from "../utils/purchasing";
import { buildAssetView, effectiveDueDateStyle, latestRecordFor, locationLabel, previewDueDateStyle, templatePointCount, userName } from "./views";

// ---------------------------------------------------------------------------------------------
// Draft shapes the screens send
// ---------------------------------------------------------------------------------------------

type MetaKeys = keyof Meta;

/** A record as a run builds it. The data layer assigns record ID, cert number and UUID. */
export type RecordDraft = Omit<CalibrationRecord, "recordId" | "certNumber" | "uuid" | "active" | MetaKeys>;

/** A template as the designer builds it. The data layer sets the revision. */
export type TemplateDraft = Omit<CalibrationSheetTemplate, "active" | "revision" | MetaKeys>;

export type ContractorDraft = Omit<Contractor, "active" | MetaKeys>;

/** A new asset as the form builds it (IDs already resolved). */
export type NewAssetInput = Omit<
  CalibrationAsset,
  "uuid" | "lastResult" | "needsReview" | MetaKeys
>;

/** Fields an edit may change. */
export type AssetPatch = Partial<
  Omit<CalibrationAsset, "id" | "uuid" | "lastCal" | "lastResult" | MetaKeys>
>;

export class DataError extends Error {}

/**
 * Test switches for the mock layer (C7): a fake delay on every save, and "fail the next save",
 * so loading and error states can be tried before the Rust side exists.
 * In `npm run tauri dev`, open the dev tools console and type e.g.
 *   __mock.delayMs = 800      or      __mock.failNext = true
 */
export const mockOptions = { delayMs: 0, failNext: false };
if (import.meta.env?.DEV && typeof window !== "undefined") (window as unknown as { __mock: typeof mockOptions }).__mock = mockOptions;

async function simulate(): Promise<void> {
  if (mockOptions.delayMs > 0) await new Promise((r) => setTimeout(r, mockOptions.delayMs));
  if (mockOptions.failNext) {
    mockOptions.failNext = false;
    throw new DataError("Simulated save failure (mock layer test switch).");
  }
}

// ---------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------

const now = () => formatLocalDateTime(new Date());

function created(at: string, by: string): Meta {
  return { version: 1, createdAt: at, createdBy: by, updatedAt: at, updatedBy: by };
}

function bumped<T extends Meta>(item: T, at: string, by: string): T {
  return { ...item, version: item.version + 1, updatedAt: at, updatedBy: by };
}

/** Adds one audit entry. Revision number = entries this item already has + 1. */
function withAudit(
  db: DbState,
  at: string,
  entry: Omit<AuditRevision, "id" | "timestamp" | "actorId" | "actor" | "revisionNumber">
): DbState {
  const revisionNumber =
    db.auditLog.filter((e) => e.entityType === entry.entityType && e.entityId === entry.entityId)
      .length + 1;
  const full: AuditRevision = {
    // Unique without looking at the others, so two PCs on a shared database never pick the same one.
    id: newId("AUD"),
    timestamp: at,
    actorId: actorOf(db),
    actor: userName(db, actorOf(db)),
    revisionNumber,
    ...entry,
  };
  return { ...db, auditLog: [full, ...db.auditLog] };
}

const assetLabel = (a: Pick<CalibrationAsset, "id" | "name">) => `${a.id} ${a.name}`;

/** Text for an asset field in the audit log, with IDs turned into names. */
function describeAssetField(db: DbState, key: keyof CalibrationAsset, value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  switch (key) {
    case "typeId":
      return db.taxonomy.find((t) => t.id === value)?.name ?? String(value);
    case "subtypeId":
      return (
        db.taxonomy.flatMap((t) => t.subtypes).find((s) => s.id === value)?.name ?? String(value)
      );
    case "departmentId":
      return db.departments.find((d) => d.id === value)?.name ?? String(value);
    case "ownerPersonId":
      return db.people.find((p) => p.id === value)?.name ?? String(value);
    case "locationId":
      return locationLabel(db.locations, String(value)) || String(value);
    case "assignedContractorId":
    case "custodyContractorId":
      return db.contractors.find((c) => c.id === value)?.name ?? String(value);
    case "accreditationsRequired":
      return (
        (value as string[])
          .map((id) => db.accreditations.find((a) => a.id === id)?.name ?? id)
          .join(", ") || "—"
      );
    case "isStandard":
      return value ? "Yes" : "No";
    case "resolution": {
      const r = value as { value: number; unit: string };
      return `${r.value} ${r.unit}`;
    }
    default:
      return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

const ASSET_FIELD_LABELS: Partial<Record<keyof CalibrationAsset, string>> = {
  name: "Name",
  manufacturer: "Manufacturer",
  model: "Model",
  serial: "Serial",
  typeId: "Discipline",
  subtypeId: "Sub-discipline",
  departmentId: "Department",
  ownerPersonId: "Owner",
  locationId: "Location",
  lifecycle: "Lifecycle",
  lifecycleReason: "Lifecycle reason",
  calRequirement: "Calibration requirement",
  limitedCalNote: "Limited calibration note",
  isStandard: "Is a standard",
  resolution: "Resolution",
  calibrationProvider: "Calibrated by",
  assignedContractorId: "Contractor",
  custody: "Custody",
  custodyContractorId: "At contractor",
  accreditationsRequired: "Accreditations required",
  intervalMonths: "Interval (months)",
  dueDateStyle: "Due date style",
  dueDate: "Due date",
  rfidTag: "RFID / barcode tag",
  legacyId: "Legacy ID",
  estimatedCostCents: "Estimated cost (cents)",
  actualCostCents: "Actual cost (cents)",
  externalDueDate: "Contractor due date",
};

function diffAsset(db: DbState, before: CalibrationAsset, after: CalibrationAsset): AuditChange[] {
  const changes: AuditChange[] = [];
  (Object.keys(ASSET_FIELD_LABELS) as (keyof CalibrationAsset)[]).forEach((key) => {
    const a = JSON.stringify(before[key] ?? null);
    const b = JSON.stringify(after[key] ?? null);
    if (a !== b) {
      changes.push({
        field: ASSET_FIELD_LABELS[key]!,
        oldValue: describeAssetField(db, key, before[key]),
        newValue: describeAssetField(db, key, after[key]),
      });
    }
  });
  return changes;
}

// ---------------------------------------------------------------------------------------------
// Users (G1 stub: one current user, no sign-in yet)
// ---------------------------------------------------------------------------------------------

/**
 * Who a change is made by: the signed-in user, or, while the local API is handling a request, the
 * user its key belongs to.
 */
let actingAs: string | null = null;
export const actorOf = (db: Pick<DbState, "currentUserId">) => actingAs ?? db.currentUserId;

/** Runs a data-layer call as another user (the local API's key user). One at a time. */
let actQueue: Promise<unknown> = Promise.resolve();
export function runAs<T>(userId: string, f: () => Promise<T>): Promise<T> {
  const run = async () => {
    actingAs = userId;
    try {
      return await f();
    } finally {
      actingAs = null;
    }
  };
  const p = actQueue.then(run, run);
  actQueue = p.catch(() => undefined);
  return p;
}

/** Calls made by the data layer itself (e.g. adding a missing type during an import) skip the checks. */
let inner = 0;
async function asInner<T>(f: () => Promise<T>): Promise<T> {
  inner++;
  try {
    return await f();
  } finally {
    inner--;
  }
}

/** Refuses the change unless the user's role has at least one of these permissions. */
function need(...perms: Permission[]): void {
  if (inner > 0) return;
  const db = getState();
  const uid = actorOf(db);
  if (perms.some((p) => can(db, p, uid))) return;
  const role = roleOf(db, uid);
  const what = PERMISSIONS.find((p) => p.id === perms[0])?.label.toLowerCase() ?? perms[0];
  throw new DataError(`Your role (${role.name}) doesn't allow this. It needs "${what}" permission.`);
}

/** Refuses the change if the user's role can't see this asset (another department's, someone else's). */
function needAsset(db: DbState, asset: Pick<CalibrationAsset, "departmentId" | "ownerPersonId" | "id"> | undefined): void {
  if (inner > 0 || !asset) return;
  if (!canSeeAsset(db, asset, actorOf(db))) throw new DataError(`Asset ${asset.id} isn't one your role can see.`);
}


/**
 * Signs in as a user. A user with a password needs it; one without can be picked by anyone (set
 * passwords for everyone to make sign-in required). A user whose role is inactive can't sign in.
 */
export async function setCurrentUser(userId: string, password?: string): Promise<void> {
  await simulate();
  const db = getState();
  const u = db.users.find((x) => x.id === userId && x.active);
  if (!u) throw new DataError("Unknown user");
  if (!roleOf(db, userId).active) throw new DataError(`${u.name} has no active role. Ask whoever manages users.`);
  if (hasPassword(userId) && !(await checkPassword(userId, password ?? ""))) throw new DataError("That password isn't right.");
  update((s) => ({ ...s, currentUserId: userId }));
}

// ---------------------------------------------------------------------------------------------
// Managed lists (I3): find by name, or add a new entry
// ---------------------------------------------------------------------------------------------

export async function ensureDepartment(name: string): Promise<string | undefined> {
  await simulate();
  need("lists", "assets.edit", "connections");
  const clean = name.trim();
  if (!clean) return undefined;
  const existing = getState().departments.find((d) => d.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing.id;
  const at = now();
  let id = "";
  update((db) => {
    id = nextSequentialId("DEP-", db.departments.map((d) => d.id), 1);
    const next = {
      ...db,
      departments: [...db.departments, { id, name: clean, active: true, ...created(at, actorOf(db)) }],
    };
    return withAudit(next, at, {
      entityType: "Department",
      entityId: id,
      entityName: clean,
      action: "Created",
      changes: [{ field: "Name", oldValue: "—", newValue: clean }],
    });
  });
  return id;
}

export async function ensurePerson(name: string, departmentId?: string): Promise<string | undefined> {
  await simulate();
  need("lists", "assets.edit", "connections");
  const clean = name.trim();
  if (!clean) return undefined;
  const existing = getState().people.find((p) => p.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing.id;
  const at = now();
  let id = "";
  update((db) => {
    id = nextSequentialId("PER-", db.people.map((p) => p.id), 1);
    const next = {
      ...db,
      people: [...db.people, { id, name: clean, departmentId, active: true, ...created(at, actorOf(db)) }],
    };
    return withAudit(next, at, {
      entityType: "Person",
      entityId: id,
      entityName: clean,
      action: "Created",
      changes: [{ field: "Name", oldValue: "—", newValue: clean }],
    });
  });
  return id;
}

/**
 * Finds the location for a path like "Main Lab / Bay A / Shelf 02" inside an update, adding any
 * levels that don't exist yet under the right parent. Returns the deepest one.
 */
function ensureLocationPathIn(db: DbState, text: string, at: string): [DbState, string | undefined, string[]] {
  const parts = text.split("/").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return [db, undefined, []];
  let next = db;
  let parentId: string | undefined;
  const added: string[] = [];
  for (const part of parts) {
    const found = next.locations.find(
      (l) => (l.parentId ?? undefined) === parentId && l.name.trim().toLowerCase() === part.toLowerCase()
    );
    if (found) {
      if (!found.active) next = { ...next, locations: next.locations.map((l) => (l.id === found.id ? bumped({ ...l, active: true }, at, actorOf(db)) : l)) };
      parentId = found.id;
      continue;
    }
    const id = nextSequentialId("LOC-", next.locations.map((l) => l.id), 1);
    next = { ...next, locations: [...next.locations, { id, name: part, parentId, active: true, ...created(at, actorOf(db)) }] };
    added.push(id);
    parentId = id;
  }
  return [next, parentId, added];
}

/** Location text is a path, "Main Lab / Bay A / Shelf 02"; missing levels are added. */
export async function ensureLocation(text: string): Promise<string | undefined> {
  await simulate();
  need("lists", "assets.edit", "connections");
  if (!text.trim()) return undefined;
  const at = now();
  let id: string | undefined;
  update((db) => {
    const [next, leaf, added] = ensureLocationPathIn(db, text, at);
    id = leaf;
    if (!added.length) return next;
    return withAudit(next, at, {
      entityType: "Location",
      entityId: leaf!,
      entityName: locationLabel(next.locations, leaf),
      action: "Created",
      changes: added.map((a) => ({ field: "Location", oldValue: "—", newValue: locationLabel(next.locations, a) })),
    });
  });
  return id;
}

/** Adds one location, at the top level or as a sub-location of `parentId`. */
export async function addLocation(name: string, parentId?: string): Promise<string> {
  await simulate();
  need("lists");
  const clean = name.trim().replace(/\s*\/\s*/g, "-");
  if (!clean) throw new DataError("Give the location a name.");
  const at = now();
  let id = "";
  update((db) => {
    if (parentId && !db.locations.some((l) => l.id === parentId)) throw new DataError("That parent location no longer exists.");
    const clash = db.locations.find((l) => (l.parentId ?? undefined) === parentId && l.name.trim().toLowerCase() === clean.toLowerCase());
    if (clash) throw new DataError(`"${locationLabel(db.locations, clash.id)}" already exists.`);
    id = nextSequentialId("LOC-", db.locations.map((l) => l.id), 1);
    const next = { ...db, locations: [...db.locations, { id, name: clean, parentId, active: true, ...created(at, actorOf(db)) }] };
    return withAudit(next, at, {
      entityType: "Location",
      entityId: id,
      entityName: locationLabel(next.locations, id),
      action: "Created",
      changes: [{ field: "Location", oldValue: "—", newValue: locationLabel(next.locations, id) }],
    });
  });
  return id;
}

/** Renames a location or moves it under another one (its sub-locations go with it). */
export async function updateLocation(id: string, name: string, parentId: string | undefined): Promise<void> {
  await simulate();
  need("lists");
  const clean = name.trim().replace(/\s*\/\s*/g, "-");
  if (!clean) throw new DataError("Give the location a name.");
  const at = now();
  update((db) => {
    const loc = db.locations.find((l) => l.id === id);
    if (!loc) throw new DataError("That location no longer exists.");
    // Can't move a location inside itself or one of its own sub-locations.
    let p = parentId;
    while (p) {
      if (p === id) throw new DataError("A location can't go inside itself or its own sub-locations.");
      p = db.locations.find((l) => l.id === p)?.parentId;
    }
    const clash = db.locations.find((l) => l.id !== id && (l.parentId ?? undefined) === parentId && l.name.trim().toLowerCase() === clean.toLowerCase());
    if (clash) throw new DataError(`"${locationLabel(db.locations, clash.id)}" already exists.`);
    const before = locationLabel(db.locations, id);
    const next = { ...db, locations: db.locations.map((l) => (l.id === id ? bumped({ ...l, name: clean, parentId }, at, actorOf(db)) : l)) };
    const after = locationLabel(next.locations, id);
    if (before === after) return db;
    return withAudit(next, at, {
      entityType: "Location",
      entityId: id,
      entityName: after,
      action: "Updated",
      changes: [{ field: "Location", oldValue: before, newValue: after }],
    });
  });
}

/**
 * Retires a location and its sub-locations (hidden from pickers; assets already there keep showing it),
 * or brings one back with the levels above it.
 */
export async function setLocationActive(id: string, active: boolean): Promise<void> {
  await simulate();
  need("lists");
  const at = now();
  update((db) => {
    const loc = db.locations.find((l) => l.id === id);
    if (!loc) throw new DataError("That location no longer exists.");
    const ids = new Set<string>([id]);
    if (!active) {
      let grew = true;
      while (grew) {
        grew = false;
        for (const l of db.locations) if (l.parentId && ids.has(l.parentId) && !ids.has(l.id)) { ids.add(l.id); grew = true; }
      }
    } else {
      let p = loc.parentId;
      while (p) { ids.add(p); p = db.locations.find((l) => l.id === p)?.parentId; }
    }
    const inUse = active ? 0 : db.assets.filter((a) => a.lifecycle === "Active" && a.locationId && ids.has(a.locationId)).length;
    const next = { ...db, locations: db.locations.map((l) => (ids.has(l.id) && l.active !== active ? bumped({ ...l, active }, at, actorOf(db)) : l)) };
    return withAudit(next, at, {
      entityType: "Location",
      entityId: id,
      entityName: locationLabel(db.locations, id),
      action: active ? "Reactivated" : "Deactivated",
      changes: [
        {
          field: "Status",
          oldValue: active ? "Retired" : "Active",
          newValue: active ? "Active" : `Retired${ids.size > 1 ? ` with ${ids.size - 1} sub-location(s)` : ""}${inUse ? `; ${inUse} asset(s) still there` : ""}`,
        },
      ],
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------------------------

export async function createAsset(
  input: NewAssetInput,
  documents: AssetDocument[] = []
): Promise<CalibrationAsset> {
  await simulate();
  need("assets.edit");
  const db0 = getState();
  needAsset(db0, input);
  if (db0.assets.some((a) => a.id.toLowerCase() === input.id.toLowerCase())) {
    throw new DataError(`Asset ID ${input.id} is already in use.`);
  }
  const at = now();
  const asset: CalibrationAsset = {
    ...input,
    uuid: crypto.randomUUID(),
    ...created(at, actorOf(db0)),
  };
  update((db) => {
    let next: DbState = { ...db, assets: [asset, ...db.assets] };
    const blank = { ...asset } as CalibrationAsset;
    (Object.keys(ASSET_FIELD_LABELS) as (keyof CalibrationAsset)[]).forEach((k) => {
      (blank as unknown as Record<string, unknown>)[k] = undefined;
    });
    next = withAudit(next, at, {
      entityType: "Asset",
      entityId: asset.id,
      entityName: assetLabel(asset),
      action: "Created",
      changes: diffAsset(next, blank, asset),
    });
    // Documents typed on the form become attachments on the asset (H2).
    const kindMap: Record<AssetDocument["docType"], AttachmentKind> = {
      Manual: "Manual",
      Datasheet: "Datasheet",
      "Previous Cert": "Certificate",
      SOP: "SOP",
    };
    const atts: Attachment[] = documents.map((d) => ({
      id: newId("ATT"),
      owner: { type: "Asset", id: asset.id },
      fileName: d.name,
      kind: kindMap[d.docType],
      active: true,
      ...created(at, actorOf(db)),
    }));
    return atts.length ? { ...next, attachments: [...next.attachments, ...atts] } : next;
  });
  return asset;
}

/**
 * Edits an asset and logs one change per field that changed.
 * Pass the version you loaded; if someone else saved in between, the save is refused (G1b).
 *
 * Rules (C2):
 *  - Changing the interval needs a reason. It's saved in the interval history with who approved
 *    it, and the due date is worked out again from the last calibration (D15, item 12).
 *  - Changing the due-date style moves the due date onto the new style, never later.
 */
export async function updateAsset(
  assetId: string,
  patch: AssetPatch,
  expectedVersion?: number,
  opts: { intervalReason?: string } = {}
): Promise<CalibrationAsset> {
  await simulate();
  need("assets.edit");
  const before = getState().assets.find((a) => a.id === assetId);
  if (!before) throw new DataError(`Asset ${assetId} not found.`);
  needAsset(getState(), before);
  if (patch.departmentId !== undefined || patch.ownerPersonId !== undefined) needAsset(getState(), { ...before, ...patch });
  if (expectedVersion !== undefined && before.version !== expectedVersion) {
    throw new DataError(`${assetId} was changed by someone else. Reload it and try again.`);
  }
  const intervalChanged = patch.intervalMonths !== undefined && patch.intervalMonths !== before.intervalMonths;
  if (intervalChanged && !opts.intervalReason?.trim()) {
    throw new DataError("Changing the interval needs a reason.");
  }
  const at = now();
  let after = before;
  update((db) => {
    after = bumped({ ...before, ...patch }, at, actorOf(db));
    const oldStyle = effectiveDueDateStyle(db, before);
    const newStyle = effectiveDueDateStyle(db, after);
    if (after.lastCal && (intervalChanged || oldStyle !== newStyle)) {
      after = { ...after, dueDate: nextDueDate(after.lastCal, after.intervalMonths, newStyle) };
    } else if (!after.lastCal && oldStyle !== newStyle && after.dueDate) {
      after = { ...after, dueDate: roundDueDateEarlier(after.dueDate, newStyle) };
    }
    const changes = diffAsset(db, before, after);
    if (changes.length === 0) return db;
    let next: DbState = { ...db, assets: db.assets.map((a) => (a.id === assetId ? after : a)) };
    if (intervalChanged) {
      const change: IntervalChange = {
        id: newId("INT"),
        assetId,
        oldMonths: before.intervalMonths,
        newMonths: after.intervalMonths,
        reason: opts.intervalReason!.trim(),
        approvedBy: actorOf(db),
        at,
      };
      next = { ...next, intervalChanges: [...next.intervalChanges, change] };
      changes.push({ field: "Interval change reason", oldValue: "—", newValue: change.reason });
    }
    return withAudit(next, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: assetLabel(after),
      action: "Updated",
      changes,
    });
  });
  return after;
}

/**
 * Sets the due-date style on several assets at once (undefined = back to the default) and moves
 * each due date onto it, earlier or the same, never later (D15). One audit entry per asset.
 */
export async function applyDueDateStyle(
  assetIds: string[],
  style: DueDateStyle | undefined
): Promise<number> {
  await simulate();
  need("assets.edit");
  for (const id of assetIds) needAsset(getState(), getState().assets.find((a) => a.id === id));
  const at = now();
  let count = 0;
  update((db) => {
    const preview = new Map(previewDueDateStyle(db, assetIds, style).map((p) => [p.assetId, p]));
    let next = db;
    for (const id of assetIds) {
      const before = next.assets.find((a) => a.id === id);
      if (!before) continue;
      const p = preview.get(id);
      const after = bumped(
        { ...before, dueDateStyle: style, dueDate: p ? p.newDue : before.dueDate },
        at,
        actorOf(db)
      );
      const changes = diffAsset(next, before, after);
      if (changes.length === 0) continue;
      count++;
      next = { ...next, assets: next.assets.map((a) => (a.id === id ? after : a)) };
      next = withAudit(next, at, {
        entityType: "Asset",
        entityId: id,
        entityName: assetLabel(after),
        action: "Updated",
        changes,
      });
    }
    return next;
  });
  return count;
}


/** Marks an asset Active again, or Inactive / Retired / Lost / Out of Service, with a reason. */
export async function setAssetLifecycle(
  assetId: string,
  lifecycle: LifecycleStatus,
  reason?: string,
  opts: { storageLocationId?: string } = {}
): Promise<void> {
  await simulate();
  need("assets.edit");
  const before = getState().assets.find((a) => a.id === assetId);
  if (!before) throw new DataError(`Asset ${assetId} not found.`);
  needAsset(getState(), before);
  if (lifecycle === "In Storage" && !opts.storageLocationId) throw new DataError("Pick where it's being stored.");
  if (before.lifecycle === lifecycle && before.storageLocationId === opts.storageLocationId) return;
  const at = now();
  update((db) => {
    const storageLocationId = lifecycle === "In Storage" ? opts.storageLocationId : undefined;
    const after = bumped({ ...before, lifecycle, lifecycleReason: reason, storageLocationId }, at, actorOf(db));
    let next = { ...db, assets: db.assets.map((a) => (a.id === assetId ? after : a)) };
    if (lifecycle !== "Active") next = dropFromWorkOrders(next, assetId, `Made ${lifecycle.toLowerCase()}${reason ? `: ${reason}` : ""}`, at);
    return withAudit(next, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: assetLabel(after),
      action: lifecycle === "Active" ? "Reactivated" : "Deactivated",
      changes: [
        { field: "Lifecycle", oldValue: before.lifecycle, newValue: lifecycle },
        ...(reason ? [{ field: "Reason", oldValue: "—", newValue: reason }] : []),
        ...(before.storageLocationId !== storageLocationId
          ? [{ field: "Stored at", oldValue: before.storageLocationId ? locationLabel(db.locations, before.storageLocationId) : "—", newValue: storageLocationId ? locationLabel(db.locations, storageLocationId) : "—" }]
          : []),
      ],
    });
  });
}

/** Extends an asset's due date, with a reason. Logged; the asset keeps a list of its extensions. */
export async function extendDueDate(assetId: string, to: string, reason: string): Promise<void> {
  await simulate();
  need("extend");
  needAsset(getState(), getState().assets.find((a) => a.id === assetId));
  const before = getState().assets.find((a) => a.id === assetId);
  if (!before) throw new DataError(`Asset ${assetId} not found.`);
  if (!reason.trim()) throw new DataError("Give the reason for the extension.");
  if (!isIsoDate(to)) throw new DataError("Pick the new due date.");
  if (before.dueDate && to <= before.dueDate) throw new DataError(`The new due date must be after ${before.dueDate}.`);
  // One extension per calibration: after that it has to be calibrated.
  if (isExtended(before)) throw new DataError(`${assetId} has already been extended once since its last calibration. Calibrate it instead.`);
  const at = now();
  update((db) => {
    const ext = { from: before.dueDate, to, reason: reason.trim(), by: actorOf(db), at };
    const after = bumped({ ...before, dueDate: to, extensions: [...(before.extensions ?? []), ext] }, at, actorOf(db));
    return withAudit({ ...db, assets: db.assets.map((a) => (a.id === assetId ? after : a)) }, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: assetLabel(after),
      action: "Updated",
      changes: [
        { field: "Due date extended", oldValue: before.dueDate || "—", newValue: to },
        { field: "Reason", oldValue: "—", newValue: reason.trim() },
      ],
    });
  });
}

/** Extended since its last calibration (the latest extension set the current due date). */
export function isExtended(a: Pick<CalibrationAsset, "extensions" | "dueDate" | "lastCal">): boolean {
  const last = a.extensions?.[a.extensions.length - 1];
  return !!last && last.to === a.dueDate && (!a.lastCal || last.at.slice(0, 10) >= a.lastCal);
}

/** Opens a sealed gauge: its calibration period starts on this date. */
export async function unsealAsset(assetId: string, on: string): Promise<void> {
  await simulate();
  need("assets.edit", "calibrate");
  needAsset(getState(), getState().assets.find((a) => a.id === assetId));
  const before = getState().assets.find((a) => a.id === assetId);
  if (!before) throw new DataError(`Asset ${assetId} not found.`);
  if (!before.sealedSince) throw new DataError(`${assetId} isn't sealed.`);
  if (on < before.sealedSince) throw new DataError(`It was sealed on ${before.sealedSince}; pick that day or later.`);
  const at = now();
  update((db) => {
    const due = nextDueDate(on, before.intervalMonths, effectiveDueDateStyle(db, before));
    const after = bumped({ ...before, sealedSince: undefined, unsealedOn: on, dueDate: due }, at, actorOf(db));
    return withAudit({ ...db, assets: db.assets.map((a) => (a.id === assetId ? after : a)) }, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: assetLabel(after),
      action: "Updated",
      changes: [
        { field: "Seal", oldValue: `Sealed ${before.sealedSince}`, newValue: `Opened ${on}` },
        { field: "Due date", oldValue: "Pending (sealed)", newValue: due },
      ],
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Import (G4, grows into G1c)
// ---------------------------------------------------------------------------------------------

/** One checked row from the import screen. List entries are given by name and created if new. */
export interface ImportRow {
  asset: Omit<NewAssetInput, "departmentId" | "ownerPersonId" | "locationId">;
  departmentName: string;
  ownerName: string;
  locationText: string;
}

/** Finds a department / person / location by name inside an update, adding it if it's new. */
function ensureListIn(
  db: DbState,
  kind: "department" | "person" | "location",
  name: string,
  at: string
): [DbState, string | undefined] {
  const clean = name.trim();
  if (!clean) return [db, undefined];
  const by = actorOf(db);
  if (kind === "department") {
    const found = db.departments.find((d) => d.name.toLowerCase() === clean.toLowerCase());
    if (found) return [db, found.id];
    const id = nextSequentialId("DEP-", db.departments.map((d) => d.id), 1);
    return [{ ...db, departments: [...db.departments, { id, name: clean, active: true, ...created(at, by) }] }, id];
  }
  if (kind === "person") {
    const found = db.people.find((p) => p.name.toLowerCase() === clean.toLowerCase());
    if (found) return [db, found.id];
    const id = nextSequentialId("PER-", db.people.map((p) => p.id), 1);
    return [{ ...db, people: [...db.people, { id, name: clean, active: true, ...created(at, by) }] }, id];
  }
  const [next, leaf] = ensureLocationPathIn(db, clean, at);
  return [next, leaf];
}

/**
 * Adds many assets in one save: either all of them go in or none do (G1c part 3).
 * Rows were checked on the import screen; this checks IDs again and refuses the whole import
 * if any is already taken. Writes one audit entry for the import and one per asset.
 */
export async function importAssets(
  rows: ImportRow[],
  info: { fileName: string; skipped: number }
): Promise<number> {
  await simulate();
  need("assets.edit");
  const db0 = getState();
  const taken = new Set(db0.assets.map((a) => a.id.toLowerCase()));
  const seen = new Set<string>();
  for (const r of rows) {
    const key = r.asset.id.toLowerCase();
    if (taken.has(key) || seen.has(key)) {
      throw new DataError(`Asset ID ${r.asset.id} is already in use. Nothing was imported.`);
    }
    seen.add(key);
    // A scoped role can only add assets it would see (its department's, or its own).
    if (inner === 0 && roleOf(db0, actorOf(db0)).scope !== "all") {
      const departmentId = db0.departments.find((d) => d.name.toLowerCase() === r.departmentName.trim().toLowerCase())?.id;
      const ownerPersonId = db0.people.find((p) => p.name.toLowerCase() === r.ownerName.trim().toLowerCase())?.id;
      needAsset(db0, { id: r.asset.id, departmentId, ownerPersonId });
    }
  }
  const at = now();
  update((db) => {
    let next = db;
    const added: CalibrationAsset[] = [];
    for (const r of rows) {
      let departmentId: string | undefined;
      let ownerPersonId: string | undefined;
      let locationId: string | undefined;
      [next, departmentId] = ensureListIn(next, "department", r.departmentName, at);
      [next, ownerPersonId] = ensureListIn(next, "person", r.ownerName, at);
      [next, locationId] = ensureListIn(next, "location", r.locationText, at);
      added.push({
        ...r.asset,
        departmentId,
        ownerPersonId,
        locationId,
        uuid: crypto.randomUUID(),
        ...created(at, actorOf(db)),
      });
    }
    next = { ...next, assets: [...added, ...next.assets] };
    for (const a of added) {
      next = withAudit(next, at, {
        entityType: "Asset",
        entityId: a.id,
        entityName: assetLabel(a),
        action: "Imported",
        changes: [{ field: "Added by import", oldValue: "—", newValue: info.fileName }],
      });
    }
    return withAudit(next, at, {
      entityType: "Asset",
      entityId: "IMPORT",
      entityName: `Import from ${info.fileName}`,
      action: "Imported",
      changes: [
        { field: "File", oldValue: "—", newValue: info.fileName },
        { field: "Added", oldValue: "—", newValue: String(added.length) },
        { field: "Skipped", oldValue: "—", newValue: String(info.skipped) },
      ],
    });
  });
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// Attachments (H2). Only the record for now; the Rust side will copy the file in.
// ---------------------------------------------------------------------------------------------

/**
 * Adds a file to an asset, procedure, record, contractor… `file` is the uploaded file (its bytes
 * are kept with putFile until the Rust side stores them), or just a name for older callers.
 */
export async function addAttachment(
  owner: EntityRef,
  file: File | string,
  kind: AttachmentKind,
  note?: string
): Promise<Attachment> {
  await simulate();
  need("assets.edit", "calibrate", "sendouts", "purchasing", "library", "settings");
  if (owner.type === "Asset") needAsset(getState(), getState().assets.find((a) => a.id === owner.id));
  const at = now();
  let att!: Attachment;
  const fileName = typeof file === "string" ? file : file.name;
  update((db) => {
    att = {
      id: newId("ATT"),
      owner,
      fileName,
      size: typeof file === "string" ? undefined : file.size,
      mimeType: typeof file === "string" ? undefined : file.type || undefined,
      kind,
      note,
      active: true,
      ...created(at, actorOf(db)),
    };
    if (typeof file !== "string") putFile(att.id, file);
    const next = { ...db, attachments: [...db.attachments, att] };
    return withAudit(next, at, {
      entityType: owner.type,
      entityId: owner.id,
      entityName: owner.id,
      action: "Updated",
      changes: [{ field: `${kind} file`, oldValue: "—", newValue: fileName }],
    });
  });
  return att;
}

/** Links an uploaded accreditation certificate to the accreditation a contractor holds. */
export async function setAccreditationCertificate(contractorId: string, accreditationId: string, attachmentId: string): Promise<void> {
  need("sendouts", "lists");
  const at = now();
  update((db) => ({
    ...db,
    contractors: db.contractors.map((c) =>
      c.id !== contractorId
        ? c
        : bumped(
            { ...c, accreditationsHeld: c.accreditationsHeld.map((h) => (h.accreditationId === accreditationId ? { ...h, attachmentId } : h)) },
            at,
            actorOf(db)
          )
    ),
  }));
}

/** Marks a file inactive (kept in history, hidden from lists). */
export async function removeAttachment(attachmentId: string): Promise<void> {
  await simulate();
  need("assets.edit", "sendouts", "purchasing", "library", "settings");
  const at = now();
  update((db) => {
    const att = db.attachments.find((x) => x.id === attachmentId);
    if (!att || !att.active) return db;
    const next = { ...db, attachments: db.attachments.map((x) => (x.id === attachmentId ? bumped({ ...x, active: false }, at, actorOf(db)) : x)) };
    return withAudit(next, at, {
      entityType: att.owner.type,
      entityId: att.owner.id,
      entityName: att.owner.id,
      action: "Updated",
      changes: [{ field: `${att.kind} file`, oldValue: att.fileName, newValue: "Removed" }],
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Contractors
// ---------------------------------------------------------------------------------------------

export async function saveContractor(draft: ContractorDraft, isNew: boolean): Promise<Contractor> {
  await simulate();
  need("sendouts");
  const at = now();
  let saved!: Contractor;
  update((db) => {
    const existing = db.contractors.find((c) => c.id === draft.id);
    saved =
      isNew || !existing
        ? { ...draft, active: true, ...created(at, actorOf(db)) }
        : bumped({ ...existing, ...draft }, at, actorOf(db));
    const changes: AuditChange[] = [];
    const fields: [keyof ContractorDraft, string][] = [
      ["name", "Name"],
      ["accountCode", "Account / vendor code"],
      ["vendorKind", "What they are"],
      ["paymentTerms", "Payment terms"],
    ];
    fields.forEach(([k, label]) => {
      const before = existing ? String(existing[k] ?? "") : "";
      const after = String(saved[k] ?? "");
      if (before !== after) changes.push({ field: label, oldValue: before || "—", newValue: after || "—" });
    });
    const count = (c?: Contractor) =>
      c ? `${c.locations.filter((l) => l.active).length} sites, ${c.contacts.filter((x) => x.active).length} contacts` : "—";
    const accText = (c?: Contractor) =>
      c
        ? c.accreditationsHeld
            .map((h) => {
              const n = db.accreditations.find((x) => x.id === h.accreditationId)?.name ?? h.accreditationId;
              return `${n}${h.certNumber ? ` #${h.certNumber}` : ""}${h.expiryDate ? ` exp ${h.expiryDate}` : ""}`;
            })
            .join(", ") || "—"
        : "—";
    if (accText(existing) !== accText(saved)) {
      changes.push({ field: "Accreditations held", oldValue: accText(existing), newValue: accText(saved) });
    }
    if (count(existing) !== count(saved)) {
      changes.push({ field: "Sites & contacts", oldValue: count(existing), newValue: count(saved) });
    }
    const next = {
      ...db,
      contractors: existing
        ? db.contractors.map((c) => (c.id === saved.id ? saved : c))
        : [...db.contractors, saved],
    };
    return withAudit(next, at, {
      entityType: "Contractor",
      entityId: saved.id,
      entityName: saved.name,
      action: existing ? "Updated" : "Created",
      changes,
    });
  });
  return saved;
}

/** Marks a contractor inactive (or active again). Assets still assigned to it are moved first. */
export async function setContractorActive(
  contractorId: string,
  active: boolean,
  moveAssetsTo?: string | "in-house"
): Promise<void> {
  await simulate();
  need("sendouts");
  const db0 = getState();
  const contractor = db0.contractors.find((c) => c.id === contractorId);
  if (!contractor) throw new DataError("Contractor not found.");
  const atContractor = db0.assets.filter((a) => a.custody === "At contractor" && a.custodyContractorId === contractorId);
  if (!active && atContractor.length) {
    throw new DataError(
      `${atContractor.length} asset(s) are still at ${contractor.name}. Receive or cancel them before marking it inactive.`
    );
  }
  const assigned = db0.assets.filter((a) => a.assignedContractorId === contractorId && a.lifecycle === "Active");
  if (!active && assigned.length && !moveAssetsTo) {
    throw new DataError(`Choose where ${assigned.length} assigned asset(s) should move.`);
  }
  const at = now();
  update((db) => {
    let next = db;
    if (!active && moveAssetsTo) next = reassign(next, assigned.map((a) => a.id), moveAssetsTo === "in-house" ? undefined : moveAssetsTo, at);
    const after = bumped({ ...contractor, active }, at, actorOf(db));
    next = { ...next, contractors: next.contractors.map((c) => (c.id === contractorId ? after : c)) };
    return withAudit(next, at, {
      entityType: "Contractor",
      entityId: contractorId,
      entityName: contractor.name,
      action: active ? "Reactivated" : "Deactivated",
      changes: [{ field: "Active", oldValue: active ? "No" : "Yes", newValue: active ? "Yes" : "No" }],
    });
  });
}

/** Moves assets to a contractor (or in house) inside an update, one audit entry each. */
function reassign(db: DbState, assetIds: string[], contractorId: string | undefined, at: string): DbState {
  let next = db;
  for (const id of assetIds) {
    const before = next.assets.find((a) => a.id === id);
    if (!before) continue;
    const after = bumped(
      { ...before, calibrationProvider: contractorId ? ("External" as const) : ("Internal" as const), assignedContractorId: contractorId },
      at,
      actorOf(db)
    );
    const changes = diffAsset(next, before, after);
    if (!changes.length) continue;
    next = { ...next, assets: next.assets.map((a) => (a.id === id ? after : a)) };
    next = withAudit(next, at, { entityType: "Asset", entityId: id, entityName: assetLabel(after), action: "Updated", changes });
  }
  return next;
}

/** Assigns several assets to a contractor, or back in house (D2 rows 5–7). Only changes who's
 *  assigned; physically sending them goes through createSendOut (I6). */
export async function assignAssets(assetIds: string[], contractorId: string | undefined): Promise<void> {
  await simulate();
  need("sendouts");
  const at = now();
  update((db) => reassign(db, assetIds, contractorId, at));
}

// ---------------------------------------------------------------------------------------------
// Send-outs (chain 2: an asset goes out for outside calibration)
// ---------------------------------------------------------------------------------------------

export interface SendOutInput {
  contractorId: string;
  assetIds: string[];
  sentDate: string;
  expectedReturn?: string;
  poNumber?: string;
  carrier?: string;
  tracking?: string;
  notes?: string;
  /** Raise a PO with this send-out (Part F step 4): the price of each asset's cal. */
  raisePo?: { orderDate?: string; prices: Record<string, number> };
}

/**
 * Sends assets out. The accreditation check is done by the screen first (it warns, the user
 * decides). Here: each asset's custody becomes "At contractor" and it's assigned to that
 * contractor, a work order is made for the batch, and everything is logged.
 */
export async function createSendOut(input: SendOutInput): Promise<SendOut> {
  await simulate();
  need("sendouts");
  const db0 = getState();
  const contractor = db0.contractors.find((c) => c.id === input.contractorId && c.active);
  if (!contractor) throw new DataError("Pick an active contractor.");
  if (!input.assetIds.length) throw new DataError("Pick at least one asset to send.");
  for (const id of input.assetIds) {
    const a = db0.assets.find((x) => x.id === id);
    if (!a) throw new DataError(`Asset ${id} not found.`);
    if (a.custody === "At contractor") throw new DataError(`${id} is already out at a contractor.`);
    if (a.custody === "Checked out") throw new DataError(`${id} is checked out to someone. Check it in first.`);
    if (a.lifecycle !== "Active") throw new DataError(`${id} is not active.`);
  }
  const at = now();
  let saved!: SendOut;
  update((db) => {
    const year = input.sentDate.slice(0, 4);
    const woNumber = nextSequentialId(`WO-${year}-`, db.workOrders.map((w) => w.number));
    const workOrder: WorkOrder = {
      id: newId("WO"),
      number: woNumber,
      plannedDate: input.sentDate,
      assigneeUserId: actorOf(db),
      status: "In progress",
      lines: input.assetIds.map((assetId) => ({ assetId })),
      contractorId: contractor.id,
      active: true,
      ...created(at, actorOf(db)),
    };
    saved = {
      id: newId("SO"),
      number: nextSequentialId(`SO-${year}-`, db.sendOuts.map((s) => s.number)),
      contractorId: contractor.id,
      sentDate: input.sentDate,
      expectedReturn: input.expectedReturn || undefined,
      poNumber: input.poNumber?.trim() || undefined,
      carrier: input.carrier?.trim() || undefined,
      tracking: input.tracking?.trim() || undefined,
      notes: input.notes?.trim() || undefined,
      workOrderId: workOrder.id,
      lines: input.assetIds.map((assetId) => ({ assetId })),
      status: "Sent",
      active: true,
      ...created(at, actorOf(db)),
    };
    let next: DbState = { ...db, workOrders: [...db.workOrders, workOrder], sendOuts: [...db.sendOuts, saved] };
    // Raise its PO in the same step: one outside-cal line per asset, received when it comes back.
    if (input.raisePo) {
      const lines: PoLineInput[] = input.assetIds.map((id) => {
        const a = db.assets.find((x) => x.id === id)!;
        return {
          kind: "Calibration",
          description: `Outside calibration, ${a.manufacturer} ${a.model} ${a.name}`.replace(/\s+/g, " ").trim(),
          qty: 1,
          unitPriceCents: input.raisePo!.prices[id] ?? a.estimatedCostCents ?? 0,
          assetId: id,
          sendOutId: saved.id,
        };
      });
      checkPoLines(db, lines);
      const po = newPo(next, { vendorId: contractor.id, orderDate: input.raisePo.orderDate || input.sentDate, lines, notes: `For send-out ${saved.number}` }, at);
      saved = { ...saved, purchaseOrderId: po.id, poNumber: po.number };
      next = { ...next, sendOuts: next.sendOuts.map((x) => (x.id === saved.id ? saved : x)), purchaseOrders: [...next.purchaseOrders, po] };
      next = poCreatedAudit(next, po, at, [{ field: "Send-out", oldValue: "—", newValue: saved.number }]);
    }
    for (const id of input.assetIds) {
      const before = next.assets.find((a) => a.id === id)!;
      const after = bumped(
        {
          ...before,
          custody: "At contractor" as const,
          custodyContractorId: contractor.id,
          calibrationProvider: "External" as const,
          assignedContractorId: contractor.id,
        },
        at,
        actorOf(db)
      );
      next = { ...next, assets: next.assets.map((a) => (a.id === id ? after : a)) };
      next = withAudit(next, at, {
        entityType: "Asset",
        entityId: id,
        entityName: assetLabel(after),
        action: "Updated",
        changes: [...diffAsset(next, before, after), { field: "Send-out", oldValue: "—", newValue: saved.number }],
      });
    }
    return withAudit(next, at, {
      entityType: "Send-out",
      entityId: saved.id,
      entityName: `${saved.number} to ${contractor.name}`,
      action: "Created",
      changes: [
        { field: "Assets", oldValue: "—", newValue: input.assetIds.join(", ") },
        { field: "Sent", oldValue: "—", newValue: input.sentDate },
        ...(saved.expectedReturn ? [{ field: "Expected back", oldValue: "—", newValue: saved.expectedReturn }] : []),
        ...(saved.poNumber ? [{ field: "PO", oldValue: "—", newValue: saved.poNumber }] : []),
        ...(saved.carrier ? [{ field: "Carrier", oldValue: "—", newValue: `${saved.carrier}${saved.tracking ? ` ${saved.tracking}` : ""}` }] : []),
        { field: "Work order", oldValue: "—", newValue: woNumber },
      ],
    });
  });
  return saved;
}

export interface ReceiveInput {
  receivedDate: string;
  calDate: string;
  result: "Pass" | "Adjusted & Pass" | "Fail";
  asFoundStatus: "In Tolerance" | "Out of Tolerance";
  certNumber: string;
  actualCostCents?: number;
  accreditationIds: string[];
  /** The contractor's certificate file, kept as an attachment on the record (H2). */
  certFile?: File;
}

/**
 * Receives one asset back from a send-out: custody returns, the contractor's cert becomes a
 * calibration record (so last cal, due date and status are worked out again), the cert file is
 * attached, the send-out and its work order close when every line is back. For a standard, the
 * accreditations ticked here decide its ISO/IEC 17025 status (G2 step 10).
 */
export async function receiveSendOutLine(sendOutId: string, assetId: string, input: ReceiveInput): Promise<CalibrationRecord> {
  await simulate();
  need("sendouts");
  const db0 = getState();
  const so = db0.sendOuts.find((s) => s.id === sendOutId);
  const line = so?.lines.find((l) => l.assetId === assetId);
  if (!so || !line) throw new DataError("Send-out line not found.");
  if (line.receivedAt || line.cancelledReason) throw new DataError(`${assetId} is already closed on ${so.number}.`);
  if (!input.calDate) throw new DataError("Enter the calibration date from the certificate.");
  const contractor = db0.contractors.find((c) => c.id === so.contractorId);
  const at = now();
  let record!: CalibrationRecord;
  update((db) => {
    const asset = db.assets.find((a) => a.id === assetId)!;
    const certNumber = input.certNumber.trim();
    record = {
      nextDueDate: nextDueDate(input.calDate, asset.intervalMonths, effectiveDueDateStyle(db, asset)),
      recordId: nextSequentialId(`REC-${input.calDate.slice(0, 4)}-`, db.records.map((r) => r.recordId)),
      uuid: crypto.randomUUID(),
      // The contractor's own cert number; made unique if it somehow clashes.
      certNumber: !certNumber
        ? makeCertNumber(new Date(), db.records.map((r) => r.certNumber))
        : db.records.some((r) => r.certNumber === certNumber)
          ? `${certNumber}-${so.number}`
          : certNumber,
      assetId,
      assetName: asset.name,
      assetModel: `${asset.manufacturer} ${asset.model}`,
      serial: asset.serial,
      date: input.calDate,
      technician: contractor?.name ?? "Contractor",
      standardUsed: "Contractor standards",
      standardCert: certNumber,
      tempC: 0,
      humidityPct: 0,
      overallStatus: input.result,
      asFoundStatus: input.asFoundStatus,
      workOrderId: so.workOrderId,
      performedByContractorId: so.contractorId,
      performedUnderAccreditationIds: input.accreditationIds,
      testPoints: [],
      active: true,
      ...created(at, actorOf(db)),
    };
    const afterAsset = bumped(
      {
        ...asset,
        custody: "In house" as const,
        custodyContractorId: undefined,
        lastCal: input.calDate,
        dueDate: record.nextDueDate!,
        lastResult: input.result,
        actualCostCents: input.actualCostCents ?? asset.actualCostCents,
      },
      at,
      actorOf(db)
    );
    const lines = so.lines.map((l) =>
      l.assetId === assetId
        ? {
            ...l,
            receivedAt: input.receivedDate,
            calDate: input.calDate,
            result: input.result,
            asFoundStatus: input.asFoundStatus,
            certNumber,
            actualCostCents: input.actualCostCents,
            accreditationIds: input.accreditationIds,
            recordId: record.recordId,
          }
        : l
    );
    const open = lines.filter((l) => !l.receivedAt && !l.cancelledReason).length;
    const anyReceived = lines.some((l) => l.receivedAt);
    const updatedSo = bumped(
      { ...so, lines, status: open === 0 ? (anyReceived ? ("Received" as const) : ("Cancelled" as const)) : ("Partly received" as const) },
      at,
      actorOf(db)
    );
    let next: DbState = {
      ...db,
      records: [record, ...db.records],
      assets: db.assets.map((a) => (a.id === assetId ? afterAsset : a)),
      sendOuts: db.sendOuts.map((s) => (s.id === so.id ? updatedSo : s)),
      workOrders: db.workOrders.map((w) => {
        if (w.id !== so.workOrderId) return w;
        const woLines = w.lines.map((l) => (l.assetId === assetId ? { ...l, recordId: record.recordId } : l));
        const done = woLines.every((l) => l.recordId || l.skippedReason);
        return bumped({ ...w, lines: woLines, status: done ? ("Done" as const) : w.status }, at, actorOf(db));
      }),
    };
    if (input.certFile) {
      const attId = newId("ATT");
      putFile(attId, input.certFile);
      next = {
        ...next,
        attachments: [
          ...next.attachments,
          {
            id: attId,
            owner: { type: "Calibration Record", id: record.recordId },
            fileName: input.certFile.name,
            size: input.certFile.size,
            mimeType: input.certFile.type || undefined,
            kind: "Certificate",
            active: true,
            ...created(at, actorOf(db)),
          },
        ],
      };
    }
    next = withAudit(next, at, {
      entityType: "Calibration Record",
      entityId: record.recordId,
      entityName: assetLabel(asset),
      action: "Certified",
      changes: [
        { field: "Outside calibration", oldValue: "—", newValue: `${contractor?.name ?? "Contractor"} cert ${certNumber || "—"} (${input.result})` },
        { field: "Send-out", oldValue: "—", newValue: so.number },
      ],
    });
    next = withAudit(next, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: assetLabel(asset),
      action: "Updated",
      changes: diffAsset(next, asset, afterAsset).concat([
        { field: "Last calibrated", oldValue: asset.lastCal || "—", newValue: input.calDate },
        { field: "Received from", oldValue: "—", newValue: `${contractor?.name ?? "contractor"} (${so.number})` },
      ]),
    });
    // Checking it back in receives its line on the send-out's PO (Part F step 4).
    const po = next.purchaseOrders.find((p) => p.status !== "Cancelled" && p.status !== "Closed" && p.lines.some((l) => l.sendOutId === so.id && l.assetId === assetId && l.receivedQty < l.qty));
    if (po) {
      const line = po.lines.find((l) => l.sendOutId === so.id && l.assetId === assetId)!;
      next = receivePoLinesIn(next, po.id, [{ lineId: line.id, qty: line.qty - line.receivedQty }], input.receivedDate, at, `checked in from ${so.number}`);
    }
    return withAudit(next, at, {
      entityType: "Send-out",
      entityId: so.id,
      entityName: `${so.number} to ${contractor?.name ?? "contractor"}`,
      action: "Updated",
      changes: [{ field: `${assetId} received`, oldValue: "Out", newValue: `${input.receivedDate} · ${input.result}` }],
    });
  });
  return record;
}

/** Cancels lines that haven't come back (e.g. never shipped): custody returns in house. */
export async function cancelSendOutLines(sendOutId: string, assetIds: string[], reason: string): Promise<void> {
  await simulate();
  need("sendouts");
  if (!reason.trim()) throw new DataError("Give a reason.");
  const at = now();
  update((db) => {
    const so = db.sendOuts.find((s) => s.id === sendOutId);
    if (!so) throw new DataError("Send-out not found.");
    let next = db;
    const lines = so.lines.map((l) =>
      assetIds.includes(l.assetId) && !l.receivedAt && !l.cancelledReason ? { ...l, cancelledReason: reason.trim() } : l
    );
    for (const id of assetIds) {
      const before = next.assets.find((a) => a.id === id);
      if (!before || before.custody !== "At contractor") continue;
      const after = bumped({ ...before, custody: "In house" as const, custodyContractorId: undefined }, at, actorOf(db));
      next = { ...next, assets: next.assets.map((a) => (a.id === id ? after : a)) };
      next = withAudit(next, at, {
        entityType: "Asset",
        entityId: id,
        entityName: assetLabel(after),
        action: "Updated",
        changes: [...diffAsset(next, before, after), { field: "Send-out cancelled", oldValue: so.number, newValue: reason.trim() }],
      });
    }
    const open = lines.filter((l) => !l.receivedAt && !l.cancelledReason).length;
    const anyReceived = lines.some((l) => l.receivedAt);
    const status = open === 0 ? (anyReceived ? "Received" : "Cancelled") : anyReceived ? "Partly received" : "Sent";
    next = {
      ...next,
      sendOuts: next.sendOuts.map((s) => (s.id === so.id ? bumped({ ...s, lines, status }, at, actorOf(db)) : s)),
      workOrders: next.workOrders.map((w) => {
        if (w.id !== so.workOrderId) return w;
        const woLines = w.lines.map((l) => (assetIds.includes(l.assetId) && !l.recordId ? { ...l, skippedReason: reason.trim() } : l));
        const done = woLines.every((l) => l.recordId || l.skippedReason);
        return bumped({ ...w, lines: woLines, status: done ? (woLines.some((l) => l.recordId) ? "Done" : "Cancelled") : w.status }, at, actorOf(db));
      }),
    };
    return withAudit(next, at, {
      entityType: "Send-out",
      entityId: so.id,
      entityName: so.number,
      action: "Updated",
      changes: [{ field: "Cancelled", oldValue: assetIds.join(", "), newValue: reason.trim() }],
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Equipment types and sheet templates
// ---------------------------------------------------------------------------------------------

/** Saves the type/subtype tree; `summary` is one plain-words line per change, each logged. */
export async function saveTaxonomy(types: EquipmentType[], summary: string | string[]): Promise<void> {
  const lines = (Array.isArray(summary) ? summary : [summary]).filter(Boolean);
  await simulate();
  need("library");
  const at = now();
  update((db) =>
    withAudit({ ...db, taxonomy: types }, at, {
      entityType: "Taxonomy",
      entityId: "TAX-MASTER",
      entityName: "Disciplines",
      action: "Updated",
      changes: lines.map((line) => ({ field: "Change", oldValue: "—", newValue: line })),
    })
  );
}

/** A short ID from a name: "Torque Wrench" → "torque-wrench", made unique among `taken`. */
function slugId(prefix: string, name: string, taken: string[]): string {
  const base = `${prefix}${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "x"}`;
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

/** Adds an equipment type from a picker (or returns the one with that name). */
export async function ensureEquipmentType(name: string): Promise<string | undefined> {
  need("library", "assets.edit", "connections");
  const clean = name.trim();
  if (!clean) return undefined;
  const db = getState();
  const hit = db.taxonomy.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  if (hit) {
    if (hit.active === false) await asInner(() => saveTaxonomy(db.taxonomy.map((t) => (t.id === hit.id ? { ...t, active: true } : t)), `Brought back discipline "${hit.name}"`));
    return hit.id;
  }
  const id = slugId("type-", clean, db.taxonomy.map((t) => t.id));
  await asInner(() => saveTaxonomy([...db.taxonomy, { id, name: clean, subtypes: [], active: true }], `Added discipline "${clean}"`));
  return id;
}

/** Adds a subtype under a type from a picker (or returns the one with that name). */
export async function ensureSubtype(typeId: string, name: string): Promise<string | undefined> {
  need("library", "assets.edit", "connections");
  const clean = name.trim();
  if (!clean) return undefined;
  const db = getState();
  const type = db.taxonomy.find((t) => t.id === typeId);
  if (!type) throw new DataError("Pick a type first.");
  const hit = type.subtypes.find((s) => s.name.toLowerCase() === clean.toLowerCase());
  if (hit) {
    if (hit.active === false)
      await asInner(() => saveTaxonomy(
        db.taxonomy.map((t) => (t.id === typeId ? { ...t, subtypes: t.subtypes.map((s) => (s.id === hit.id ? { ...s, active: true } : s)) } : t)),
        `Brought back sub-discipline "${hit.name}" under ${type.name}`
      ));
    return hit.id;
  }
  const id = slugId("sub-", clean, db.taxonomy.flatMap((t) => t.subtypes.map((s) => s.id)));
  await asInner(() => saveTaxonomy(
    db.taxonomy.map((t) => (t.id === typeId ? { ...t, subtypes: [...t.subtypes, { id, name: clean, active: true }] } : t)),
    `Added sub-discipline "${clean}" under ${type.name}`
  ));
  return id;
}

/** Text for a template detail in the log, with IDs turned into names. */
function describeTemplateField(db: DbState, key: string, value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  switch (key) {
    case "minutesPerUnit":
      return `${value} min`;
    case "typeId":
      return db.taxonomy.find((t) => t.id === value)?.name ?? String(value);
    case "subtypeId":
      return db.taxonomy.flatMap((t) => t.subtypes).find((s) => s.id === value)?.name ?? String(value);
    case "departmentId":
      return db.departments.find((d) => d.id === value)?.name ?? String(value);
    case "procedureId": {
      const p = db.procedures.find((x) => x.id === value);
      return p ? `${p.number} Rev ${p.revision}` : String(value);
    }
    case "recommendedStandardId": {
      const a = db.assets.find((x) => x.id === value);
      return a ? assetLabel(a) : String(value);
    }
    case "standardNeeds": {
      const list = value as StandardNeed[];
      return list.length ? list.map((n) => `${needLabel(db, n)}${n.accuracy ? ` (${n.accuracy})` : ""}`).join(", ") : "—";
    }
    default:
      return String(value);
  }
}

const countText = (t: Pick<CalibrationSheetTemplate, "sections">) => {
  const p = templatePointCount(t);
  return `${t.sections.length} section${t.sections.length === 1 ? "" : "s"}, ${p} point${p === 1 ? "" : "s"}`;
};

const TEMPLATE_FIELDS: [keyof CalibrationSheetTemplate, string][] = [
  ["name", "Name"],
  ["archetype", "Kind"],
  ["make", "Make"],
  ["model", "Model"],
  ["typeId", "Discipline"],
  ["subtypeId", "Sub-discipline"],
  ["departmentId", "Department"],
  ["procedureId", "Procedure"],
  ["recommendedStandardId", "Recommended standard"],
  ["standardNeeds", "Standards needed"],
  ["minutesPerUnit", "Time per unit"],
  ["canBeSealed", "Can be sealed"],
];

/**
 * Saves a template. Editing keeps the previous revision in history and raises the revision,
 * so records keep pointing at the revision they used (I1).
 * Logged as made / edited only: which details changed and the point and section counts, not
 * every row (D6 step 10).
 */
export async function saveTemplate(
  draft: TemplateDraft,
  isNew: boolean,
  revisionNote?: string
): Promise<CalibrationSheetTemplate> {
  await simulate();
  need("library");
  const at = now();
  if (!draft.name.trim()) throw new DataError("Give the sheet a name.");
  if (!draft.sections.length) throw new DataError("Add at least one section.");
  let saved!: CalibrationSheetTemplate;
  update((db) => {
    const existing = isNew ? undefined : db.templates.find((t) => t.id === draft.id);
    if (!isNew && !existing) throw new DataError("That sheet no longer exists.");
    if (isNew && db.templates.some((t) => t.id === draft.id)) throw new DataError("A sheet with that ID already exists.");
    const clash = db.templates.find(
      (t) => t.id !== draft.id && t.active && t.name.trim().toLowerCase() === draft.name.trim().toLowerCase()
    );
    if (clash) throw new DataError(`Another sheet is already called "${clash.name}".`);

    if (draft.procedureId && !db.procedures.some((p) => p.id === draft.procedureId)) throw new DataError("That procedure no longer exists.");
    if (draft.minutesPerUnit !== undefined && !(draft.minutesPerUnit > 0 && draft.minutesPerUnit <= 24 * 60))
      throw new DataError("Time per unit must be between 1 minute and 24 hours.");
    const note = revisionNote?.trim() || undefined;
    saved = existing
      ? bumped(
          { ...existing, ...draft, revision: existing.revision + 1, revisionNote: note, updatedAtText: at.slice(0, 16) },
          at,
          actorOf(db)
        )
      : { ...draft, revision: 1, revisionNote: note, updatedAtText: at.slice(0, 16), active: true, ...created(at, actorOf(db)) };

    const changes: AuditRevision["changes"] = [];
    if (existing) {
      for (const [key, label] of TEMPLATE_FIELDS) {
        const o = describeTemplateField(db, key, existing[key]);
        const n = describeTemplateField(db, key, saved[key]);
        if (o !== n) changes.push({ field: label, oldValue: o, newValue: n });
      }
      const oPts = countText(existing);
      const nPts = countText(saved);
      if (oPts !== nPts) changes.push({ field: "Points", oldValue: oPts, newValue: nPts });
      else if (JSON.stringify(existing.sections) !== JSON.stringify(saved.sections))
        changes.push({ field: "Points", oldValue: oPts, newValue: `${nPts} (rows edited)` });
    } else {
      changes.push({ field: "Points", oldValue: "—", newValue: countText(saved) });
    }
    changes.push({
      field: "Revision",
      oldValue: existing ? `Rev ${existing.revision}` : "—",
      newValue: `Rev ${saved.revision}${note ? ` — ${note}` : ""}`,
    });

    const next: DbState = {
      ...db,
      templates: existing ? db.templates.map((t) => (t.id === saved.id ? saved : t)) : [...db.templates, saved],
      templateHistory: existing ? [...db.templateHistory, { ...existing, active: false }] : db.templateHistory,
    };
    return withAudit(next, at, {
      entityType: "Sheet Template",
      entityId: saved.id,
      entityName: saved.name,
      action: existing ? "Updated" : "Created",
      changes,
    });
  });
  return saved;
}

// ---------------------------------------------------------------------------------------------
// Procedures (I4)
// ---------------------------------------------------------------------------------------------

export type ProcedureDraft = Pick<Procedure, "number" | "title" | "revision" | "note">;

/**
 * Adds or edits a procedure. A new SOP file replaces the old one (the old stays as history).
 * Document numbers are unique among active procedures.
 */
export async function saveProcedure(id: string | null, draft: ProcedureDraft, sopFile?: File): Promise<Procedure> {
  await simulate();
  need("library");
  const number = draft.number.trim();
  const title = draft.title.trim();
  if (!number) throw new DataError("Give the procedure its document number.");
  if (!title) throw new DataError("Give the procedure a title.");
  const at = now();
  let saved!: Procedure;
  update((db) => {
    const existing = id ? db.procedures.find((p) => p.id === id) : undefined;
    if (id && !existing) throw new DataError("That procedure no longer exists.");
    const clash = db.procedures.find((p) => p.id !== id && p.active && p.number.trim().toLowerCase() === number.toLowerCase());
    if (clash) throw new DataError(`${clash.number} is already in the list.`);
    const procId = existing?.id ?? nextSequentialId("PRC-", db.procedures.map((p) => p.id), 1);
    let attachments = db.attachments;
    let sopAttachmentId = existing?.sopAttachmentId;
    const oldSop = attachments.find((a) => a.id === sopAttachmentId);
    if (sopFile) {
      const attId = newId("ATT");
      putFile(attId, sopFile);
      attachments = attachments
        .map((a) => (a.id === oldSop?.id ? bumped({ ...a, active: false }, at, actorOf(db)) : a))
        .concat({
          id: attId,
          owner: { type: "Procedure", id: procId },
          fileName: sopFile.name,
          size: sopFile.size,
          mimeType: sopFile.type || undefined,
          kind: "SOP",
          active: true,
          ...created(at, actorOf(db)),
        });
      sopAttachmentId = attId;
    }
    const fields = { number, title, revision: draft.revision.trim(), note: draft.note?.trim() || undefined, sopAttachmentId };
    saved = existing
      ? bumped({ ...existing, ...fields }, at, actorOf(db))
      : { id: procId, ...fields, active: true, ...created(at, actorOf(db)) };
    const show = (p: Procedure) => `${p.number} Rev ${p.revision || "—"}: ${p.title}`;
    const changes: AuditChange[] = [];
    if (!existing) changes.push({ field: "Procedure", oldValue: "—", newValue: show(saved) });
    else {
      if (existing.number !== saved.number) changes.push({ field: "Number", oldValue: existing.number, newValue: saved.number });
      if (existing.title !== saved.title) changes.push({ field: "Title", oldValue: existing.title, newValue: saved.title });
      if (existing.revision !== saved.revision) changes.push({ field: "Revision", oldValue: existing.revision || "—", newValue: saved.revision || "—" });
      if ((existing.note ?? "") !== (saved.note ?? "")) changes.push({ field: "Note", oldValue: existing.note || "—", newValue: saved.note || "—" });
    }
    if (sopFile) changes.push({ field: "SOP file", oldValue: oldSop?.fileName ?? "—", newValue: sopFile.name });
    if (existing && !changes.length) return db;
    const next = {
      ...db,
      attachments,
      procedures: existing ? db.procedures.map((p) => (p.id === saved.id ? saved : p)) : [...db.procedures, saved],
    };
    return withAudit(next, at, { entityType: "Procedure", entityId: saved.id, entityName: saved.number, action: existing ? "Updated" : "Created", changes });
  });
  return saved;
}

/** Retires a procedure (sheets that use it keep it; it's hidden from the picker) or restores it. */
export async function setProcedureActive(id: string, active: boolean): Promise<void> {
  await simulate();
  need("library");
  const at = now();
  update((db) => {
    const p = db.procedures.find((x) => x.id === id);
    if (!p) throw new DataError("That procedure no longer exists.");
    if (p.active === active) return db;
    if (active) {
      const clash = db.procedures.find((x) => x.id !== id && x.active && x.number.trim().toLowerCase() === p.number.trim().toLowerCase());
      if (clash) throw new DataError(`Another active procedure is numbered ${clash.number}.`);
    }
    const next = { ...db, procedures: db.procedures.map((x) => (x.id === id ? bumped({ ...x, active }, at, actorOf(db)) : x)) };
    return withAudit(next, at, {
      entityType: "Procedure",
      entityId: id,
      entityName: p.number,
      action: active ? "Reactivated" : "Deactivated",
      changes: [{ field: "Status", oldValue: active ? "Retired" : "Active", newValue: active ? "Active" : "Retired" }],
    });
  });
}

/** Retire a sheet (kept with its revisions, hidden from the run) or bring it back (D4 step 7). */
export async function setTemplateActive(templateId: string, active: boolean, reason?: string): Promise<void> {
  await simulate();
  need("library");
  const at = now();
  update((db) => {
    const t = db.templates.find((x) => x.id === templateId);
    if (!t) throw new DataError("That sheet no longer exists.");
    if (t.active === active) return db;
    if (active) {
      const clash = db.templates.find(
        (x) => x.id !== t.id && x.active && x.name.trim().toLowerCase() === t.name.trim().toLowerCase()
      );
      if (clash) throw new DataError(`Another active sheet is called "${clash.name}". Rename one first.`);
    }
    const next = { ...db, templates: db.templates.map((x) => (x.id === t.id ? bumped({ ...x, active }, at, actorOf(db)) : x)) };
    return withAudit(next, at, {
      entityType: "Sheet Template",
      entityId: t.id,
      entityName: t.name,
      action: active ? "Reactivated" : "Deactivated",
      changes: [{ field: "Status", oldValue: active ? "Retired" : "Active", newValue: `${active ? "Active" : "Retired"}${reason ? ` — ${reason}` : ""}` }],
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Uncertainty tables (D11): each save is a new version
// ---------------------------------------------------------------------------------------------

/** One log line per entry added, changed, or marked inactive / active again (D11 step 6). */
function entryChanges(before: UncertaintyEntry[], after: UncertaintyEntry[]): AuditChange[] {
  const text = (e: UncertaintyEntry) => `${e.functionName} ${e.rangeLow}–${e.rangeHigh} ${e.unit}: ${e.cpuSpec} (k=${e.k})${e.source ? `, ${e.source}` : ""}`;
  const out: AuditChange[] = [];
  for (const e of after) {
    const o = before.find((x) => x.id === e.id);
    if (!o) out.push({ field: "Entry added", oldValue: "—", newValue: text(e) });
    else if (o.active && !e.active) out.push({ field: "Entry marked inactive", oldValue: text(o), newValue: "Inactive" });
    else if (!o.active && e.active) out.push({ field: "Entry made active", oldValue: "Inactive", newValue: text(e) });
    else if (text(o) !== text(e) || o.attachmentId !== e.attachmentId) out.push({ field: "Entry changed", oldValue: text(o), newValue: text(e) });
  }
  return out;
}

export async function saveUncertaintyTable(
  standardAssetId: string,
  entries: UncertaintyEntry[],
  effectiveDate: string,
  reviewByDate?: string,
  note?: string
): Promise<UncertaintyTable> {
  await simulate();
  need("library");
  const at = now();
  let saved!: UncertaintyTable;
  update((db) => {
    const current = db.uncertaintyTables
      .filter((t) => t.standardAssetId === standardAssetId && t.active)
      .sort((a, b) => b.tableVersion - a.tableVersion)[0];
    saved = {
      id: newId("UT"),
      standardAssetId,
      tableVersion: (current?.tableVersion ?? 0) + 1,
      effectiveDate,
      reviewByDate,
      note,
      entries,
      active: true,
      ...created(at, actorOf(db)),
    };
    const next = {
      ...db,
      uncertaintyTables: [
        ...db.uncertaintyTables.map((t) => (t.id === current?.id ? { ...t, active: false } : t)),
        saved,
      ],
    };
    const std = db.assets.find((a) => a.id === standardAssetId);
    return withAudit(next, at, {
      entityType: "Uncertainty Table",
      entityId: standardAssetId,
      entityName: std ? assetLabel(std) : standardAssetId,
      action: current ? "Updated" : "Created",
      changes: [
        {
          field: "Table version",
          oldValue: current ? `v${current.tableVersion}` : "—",
          newValue: `v${saved.tableVersion} (${entries.filter((e) => e.active).length} entries)${note ? ` — ${note}` : ""}`,
        },
        ...entryChanges(current?.entries ?? [], entries),
      ],
    });
  });
  return saved;
}

// ---------------------------------------------------------------------------------------------
// Uncertainty budgets
// ---------------------------------------------------------------------------------------------

export type BudgetDraft = Omit<UncertaintyBudget, MetaKeys | "active" | "id"> & { id?: string };

function budgetSummary(b: Pick<UncertaintyBudget, "functionName" | "rangeLow" | "rangeHigh" | "unit" | "contributors">): string {
  return `${b.functionName} ${b.rangeLow}–${b.rangeHigh} ${b.unit}, ${b.contributors.filter((c) => c.active !== false).length} contributors`;
}

/** Saves a budget (new, or a new version of an existing one). Logged with what changed. */
export async function saveBudget(draft: BudgetDraft): Promise<UncertaintyBudget> {
  await simulate();
  need("library");
  if (!draft.name.trim()) throw new DataError("Give the budget a name.");
  if (!draft.unit.trim()) throw new DataError("Pick the unit the budget is combined in.");
  if (!(draft.rangeHigh >= draft.rangeLow)) throw new DataError("The range's high end must be at or above the low end.");
  const at = now();
  let saved!: UncertaintyBudget;
  update((db) => {
    const existing = draft.id ? db.uncertaintyBudgets.find((b) => b.id === draft.id) : undefined;
    const id = existing?.id ?? nextSequentialId("UB-", db.uncertaintyBudgets.map((b) => b.id), 1);
    saved = existing ? bumped({ ...existing, ...draft, id }, at, actorOf(db)) : { ...draft, id, active: true, ...created(at, actorOf(db)) };
    const std = db.assets.find((a) => a.id === saved.standardAssetId);
    const changes: AuditRevision["changes"] = existing
      ? [
          ...(existing.name !== saved.name ? [{ field: "Name", oldValue: existing.name, newValue: saved.name }] : []),
          ...(existing.standardAssetId !== saved.standardAssetId
            ? [{ field: "Standard", oldValue: existing.standardAssetId ?? "—", newValue: std ? assetLabel(std) : "—" }]
            : []),
          ...(budgetSummary(existing) !== budgetSummary(saved) ? [{ field: "Scope", oldValue: budgetSummary(existing), newValue: budgetSummary(saved) }] : []),
          ...(JSON.stringify(existing.contributors) !== JSON.stringify(saved.contributors)
            ? [{ field: "Contributors", oldValue: `${existing.contributors.length}`, newValue: `${saved.contributors.length} (edited)` }]
            : []),
        ]
      : [{ field: "Budget", oldValue: "—", newValue: `${saved.name}: ${budgetSummary(saved)}` }];
    const next = { ...db, uncertaintyBudgets: existing ? db.uncertaintyBudgets.map((b) => (b.id === id ? saved : b)) : [...db.uncertaintyBudgets, saved] };
    return withAudit(next, at, { entityType: "Uncertainty Budget", entityId: id, entityName: saved.name, action: existing ? "Updated" : "Created", changes });
  });
  return saved;
}

export async function setBudgetActive(id: string, active: boolean, reason?: string): Promise<void> {
  await simulate();
  need("library");
  const at = now();
  update((db) => {
    const b = db.uncertaintyBudgets.find((x) => x.id === id);
    if (!b) throw new DataError("Budget not found.");
    return withAudit(
      { ...db, uncertaintyBudgets: db.uncertaintyBudgets.map((x) => (x.id === id ? bumped({ ...x, active }, at, actorOf(db)) : x)) },
      at,
      { entityType: "Uncertainty Budget", entityId: id, entityName: b.name, action: active ? "Reactivated" : "Deactivated", changes: [{ field: "Active", oldValue: active ? "No" : "Yes", newValue: active ? "Yes" : `No${reason ? ` (${reason})` : ""}` }] }
    );
  });
}

/**
 * Puts a budget's CPU into its standard's uncertainty table as a new table version: replaces the
 * entry that came from this budget before, or adds one.
 */
export async function sendBudgetToTable(budgetId: string, cpuSpec: string, k: number): Promise<UncertaintyTable> {
  need("library");
  const db = getState();
  const b = db.uncertaintyBudgets.find((x) => x.id === budgetId);
  if (!b) throw new DataError("Budget not found.");
  if (!b.standardAssetId) throw new DataError("Pick the standard this budget is for first.");
  if (!b.functionName.trim()) throw new DataError("Give the budget a function name (it must match the sheet section, e.g. DC Voltage).");
  const current = db.uncertaintyTables.filter((t) => t.standardAssetId === b.standardAssetId && t.active).sort((x, y) => y.tableVersion - x.tableVersion)[0];
  const entry: UncertaintyEntry = {
    id: current?.entries.find((e) => e.budgetId === b.id)?.id ?? newId("UTE"),
    functionName: b.functionName.trim(),
    rangeLow: b.rangeLow,
    rangeHigh: b.rangeHigh,
    unit: b.unit === "%" ? "" : b.unit,
    cpuSpec,
    k: Number(k.toFixed(2)),
    source: `Budget ${b.id} (${b.name}) v${b.version}`,
    budgetId: b.id,
    withStandards: b.withStandardIds?.length ? [...b.withStandardIds] : undefined,
    // A modular budget goes in live: runs work the CPU out at each point from this snapshot.
    liveBudget: b.inputs?.length
      ? { id: b.id, version: b.version, name: b.name, unit: b.unit, kMode: b.kMode, fixedK: b.fixedK, contributors: structuredClone(b.contributors), inputs: structuredClone(b.inputs) }
      : undefined,
    active: true,
  };
  // Entries for the same function whose range overlaps are replaced by this one (kept, inactive).
  const sameCombo = (e: UncertaintyEntry) => sameSet(e.withStandards ?? [], entry.withStandards ?? []);
  const overlaps = (e: UncertaintyEntry) => e.active && sameCombo(e) && e.functionName.trim().toLowerCase() === entry.functionName.toLowerCase() && e.rangeLow <= entry.rangeHigh && e.rangeHigh >= entry.rangeLow;
  const others = (current?.entries ?? []).filter((e) => e.budgetId !== b.id).map((e) => (overlaps(e) ? { ...e, active: false } : e));
  return saveUncertaintyTable(b.standardAssetId, [...others, entry], current?.effectiveDate ?? todayLocal(), current?.reviewByDate, `CPU from budget ${b.id} v${b.version}`);
}

// ---------------------------------------------------------------------------------------------
// Certify chain (what happens automatically, chain 1)
// ---------------------------------------------------------------------------------------------

/**
 * Finalizes a calibration:
 *  - gives it a record number and the CERT- number, made once and never changed
 *  - works the asset's last cal, due date and last result out again from the new record
 *  - writes the record's audit entry and the asset's
 * (Work-order lines, send-outs and standard-failure impact join this chain in later steps.)
 */
/**
 * Saves a finished calibration as a record. When the run was a draft, the draft is closed and the
 * last data-entry session is logged in the same save.
 */
export async function finalizeCalibration(
  draft: RecordDraft,
  finalizedAt: Date,
  session?: RunSession
): Promise<CalibrationRecord> {
  await simulate();
  need("calibrate");
  needAsset(getState(), getState().assets.find((a) => a.id === draft.assetId));
  const at = formatLocalDateTime(finalizedAt);
  let record!: CalibrationRecord;
  const fromDraft = getState().drafts.find((d) => d.id === draft.draftId);
  if (fromDraft?.correctsRecordId) return finalizeCorrection(draft, fromDraft, finalizedAt, session);
  update((db) => {
    const asset = db.assets.find((a) => a.id === draft.assetId);
    if (!asset) throw new DataError(`Asset ${draft.assetId} not found.`);
    record = {
      ...draft,
      recordId: nextSequentialId(`REC-${finalizedAt.getFullYear()}-`, db.records.map((r) => r.recordId)),
      certNumber: makeCertNumber(finalizedAt, db.records.map((r) => r.certNumber)),
      uuid: crypto.randomUUID(),
      technicianId: draft.technicianId ?? actorOf(db),
      nextDueDate: nextDueDate(draft.date, asset.intervalMonths, effectiveDueDateStyle(db, asset)),
      active: true,
      ...created(at, actorOf(db)),
    };
    // Sealed after calibration: the period (and due date) start when it's opened.
    const sealedNow = Boolean(draft.sealed) && record.overallStatus !== "Fail";
    record = sealedNow ? { ...record, sealed: true, nextDueDate: undefined } : { ...record, sealed: undefined };
    const updatedAsset = bumped(
      {
        ...asset,
        lastCal: record.date,
        dueDate: sealedNow ? asset.dueDate : record.nextDueDate!,
        lastResult: record.overallStatus,
        needsReview: record.needsReview || false,
        sealedSince: sealedNow ? record.date : undefined,
        unsealedOn: sealedNow ? undefined : asset.unsealedOn,
      },
      at,
      actorOf(db)
    );
    let next: DbState = {
      ...db,
      records: [record, ...db.records],
      assets: db.assets.map((a) => (a.id === asset.id ? updatedAsset : a)),
      drafts: db.drafts.map((d) =>
        d.id === draft.draftId ? bumped({ ...d, active: false, sessions: [...d.sessions, ...(session && session.rowsEdited > 0 ? [session] : [])] }, at, actorOf(db)) : d
      ),
    };
    if (session && session.rowsEdited > 0) next = sessionAudit(next, at, draft.draftId ?? record.recordId, assetLabel(asset), session, "Updated");
    const [linked, woId] = linkRecordToWorkOrder(next, asset.id, record.recordId, at);
    next = linked;
    if (woId) {
      record = { ...record, workOrderId: woId };
      next = { ...next, records: next.records.map((r) => (r.recordId === record.recordId ? record : r)) };
    }
    next = withAudit(next, at, {
      entityType: "Calibration Record",
      entityId: record.recordId,
      entityName: assetLabel(asset),
      action: "Certified",
      changes: [
        {
          field: "Certificate & Status",
          oldValue: "In Progress",
          newValue: `${record.certNumber} (${record.overallStatus}${record.needsReview ? ", needs review" : ""})`,
        },
      ],
    });
    next = withAudit(next, at, {
      entityType: "Asset",
      entityId: asset.id,
      entityName: assetLabel(asset),
      action: "Updated",
      changes: diffAsset(next, asset, updatedAsset).concat(
        asset.lastCal !== updatedAsset.lastCal
          ? [{ field: "Last calibrated", oldValue: asset.lastCal || "—", newValue: updatedAsset.lastCal }]
          : []
      ),
    });
    return next;
  });
  return record;
}

// ---------------------------------------------------------------------------------------------
// Correcting and voiding records: the old one is always kept (inactive), never changed or deleted
// ---------------------------------------------------------------------------------------------

/** "CERT-20261214-143205" → "CERT-20261214-143205-R2", then -R3… */
function revisedCertNumber(old: string, taken: string[]): string {
  const base = old.replace(/-R\d+$/, "");
  let n = Number(/-R(\d+)$/.exec(old)?.[1] ?? 1) + 1;
  while (taken.includes(`${base}-R${n}`)) n++;
  return `${base}-R${n}`;
}

/**
 * Reopens a finished calibration to correct it: its readings, conditions and notes go into a draft,
 * with the reason. Finalizing that draft makes a corrected record (same date, revised certificate
 * number) and marks this one "corrected". Until then, nothing about the record changes.
 */
export async function reopenRecord(recordId: string, note: string): Promise<CalibrationDraft> {
  await simulate();
  need("calibrate", "review");
  const db0 = getState();
  const rec = db0.records.find((r) => r.recordId === recordId);
  if (!rec) throw new DataError("That record no longer exists.");
  needAsset(db0, db0.assets.find((a) => a.id === rec.assetId));
  if (!rec.active) throw new DataError(rec.correctedBy ? `It was already corrected by ${rec.correctedBy}: reopen that one instead.` : "A voided record can't be reopened.");
  const why = note.trim();
  if (!why) throw new DataError("Say what needs correcting and why.");
  const open = db0.drafts.find((d) => d.active && d.assetId === rec.assetId);
  if (open) throw new DataError(open.correctsRecordId ? `${rec.assetId} already has a correction open (${open.correctsRecordId}).` : `${rec.assetId} has a calibration in progress. Finish or discard it first.`);
  const at = now();
  let draft!: CalibrationDraft;
  update((db) => {
    const std = rec.testPoints.find((p) => p.referenceAssetId)?.referenceAssetId ?? "";
    draft = {
      id: nextSequentialId("RUN-", db.drafts.map((d) => d.id), 1),
      assetId: rec.assetId,
      templateId: rec.templateId ?? "",
      templateRevision: rec.templateRevision ?? 0,
      runStandardId: std,
      points: rec.testPoints,
      tempC: String(rec.tempC),
      humidityPct: String(rec.humidityPct),
      tempEndC: rec.conditionsEnd ? String(rec.conditionsEnd.tempC) : "",
      humidityEndPct: rec.conditionsEnd ? String(rec.conditionsEnd.humidityPct) : "",
      notes: rec.notes ?? "",
      correctsRecordId: rec.recordId,
      correctionNote: why,
      originalDate: rec.date,
      startedAt: at,
      elapsedSeconds: 0,
      technicianId: actorOf(db),
      sessions: [],
      active: true,
      ...created(at, actorOf(db)),
    };
    return withAudit({ ...db, drafts: [...db.drafts, draft] }, at, {
      entityType: "Calibration Record",
      entityId: rec.recordId,
      entityName: `${rec.assetId} ${rec.certNumber}`,
      action: "Updated",
      changes: [{ field: "Reopened to correct", oldValue: "—", newValue: why }],
    });
  });
  return draft;
}

/** Finalizes a correction: the new record takes the old one's date; the old one is kept, marked corrected. */
function finalizeCorrection(draft: RecordDraft, src: CalibrationDraft, finalizedAt: Date, session?: RunSession): CalibrationRecord {
  const at = formatLocalDateTime(finalizedAt);
  let record!: CalibrationRecord;
  update((db) => {
    const old = db.records.find((r) => r.recordId === src.correctsRecordId);
    if (!old || !old.active) throw new DataError("The record being corrected has changed since it was reopened.");
    const asset = db.assets.find((a) => a.id === draft.assetId);
    if (!asset) throw new DataError(`Asset ${draft.assetId} not found.`);
    const date = src.originalDate ?? old.date;
    record = {
      ...draft,
      date,
      recordId: nextSequentialId(`REC-${date.slice(0, 4)}-`, db.records.map((r) => r.recordId)),
      certNumber: revisedCertNumber(old.certNumber, db.records.map((r) => r.certNumber)),
      uuid: crypto.randomUUID(),
      technicianId: old.technicianId,
      technician: old.technician,
      corrects: old.recordId,
      correctionNote: src.correctionNote,
      workOrderId: old.workOrderId,
      nextDueDate: old.sealed ? undefined : nextDueDate(date, asset.intervalMonths, effectiveDueDateStyle(db, asset)),
      sealed: old.sealed,
      active: true,
      ...created(at, actorOf(db)),
    };
    const oldAfter = bumped({ ...old, active: false, correctedBy: record.recordId }, at, actorOf(db));
    // The asset follows only if this was its latest calibration.
    const latest = latestRecordFor(db.records, asset.id);
    const isLatest = latest?.recordId === old.recordId;
    const assetAfter = isLatest
      ? bumped({ ...asset, lastResult: record.overallStatus, needsReview: record.needsReview || false, dueDate: old.sealed ? asset.dueDate : record.nextDueDate ?? asset.dueDate }, at, actorOf(db))
      : asset;
    let next: DbState = {
      ...db,
      records: [record, ...db.records.map((r) => (r.recordId === old.recordId ? oldAfter : r))],
      assets: db.assets.map((a) => (a.id === asset.id ? assetAfter : a)),
      drafts: db.drafts.map((d) => (d.id === src.id ? bumped({ ...d, active: false, sessions: [...d.sessions, ...(session && session.rowsEdited > 0 ? [session] : [])] }, at, actorOf(db)) : d)),
    };
    next = withAudit(next, at, {
      entityType: "Calibration Record",
      entityId: old.recordId,
      entityName: `${asset.id} ${old.certNumber}`,
      action: "Updated",
      changes: [{ field: "Corrected", oldValue: `${old.certNumber} (${old.overallStatus})`, newValue: `Replaced by ${record.certNumber} (${record.overallStatus}): ${src.correctionNote}` }],
    });
    next = withAudit(next, at, {
      entityType: "Calibration Record",
      entityId: record.recordId,
      entityName: `${asset.id} ${record.certNumber}`,
      action: "Certified",
      changes: [{ field: "Correction of", oldValue: "—", newValue: `${old.certNumber}: ${src.correctionNote}` }],
    });
    if (assetAfter !== asset)
      next = withAudit(next, at, { entityType: "Asset", entityId: asset.id, entityName: assetLabel(asset), action: "Updated", changes: diffAsset(next, asset, assetAfter) });
    return next;
  });
  return record;
}

/**
 * Voids a record entered in error (wrong gauge, test run…): kept, marked void with the reason,
 * and left out of everything else. If it was the gauge's latest, the gauge goes back to the one before.
 */
export async function voidRecord(recordId: string, reason: string): Promise<void> {
  await simulate();
  need("review");
  const db0 = getState();
  const rec = db0.records.find((r) => r.recordId === recordId);
  if (!rec) throw new DataError("That record no longer exists.");
  needAsset(db0, db0.assets.find((a) => a.id === rec.assetId));
  if (!rec.active) throw new DataError("It's already corrected or void.");
  const why = reason.trim();
  if (!why) throw new DataError("Say why it's being voided.");
  const at = now();
  update((db) => {
    const asset = db.assets.find((a) => a.id === rec.assetId)!;
    const wasLatest = latestRecordFor(db.records, asset.id)?.recordId === rec.recordId;
    const records = db.records.map((r) => (r.recordId === rec.recordId ? bumped({ ...r, active: false, voidReason: why }, at, actorOf(db)) : r));
    let assetAfter = asset;
    if (wasLatest) {
      const prev = latestRecordFor(records, asset.id);
      assetAfter = bumped(
        {
          ...asset,
          lastCal: prev?.date ?? "",
          lastResult: prev?.overallStatus,
          needsReview: prev?.needsReview || false,
          dueDate: prev?.nextDueDate ?? asset.dueDate,
          sealedSince: prev?.sealed ? prev.date : undefined,
        },
        at,
        actorOf(db)
      );
    }
    let next: DbState = { ...db, records, assets: db.assets.map((a) => (a.id === asset.id ? assetAfter : a)) };
    next = withAudit(next, at, {
      entityType: "Calibration Record",
      entityId: rec.recordId,
      entityName: `${rec.assetId} ${rec.certNumber}`,
      action: "Deactivated",
      changes: [{ field: "Voided", oldValue: rec.overallStatus, newValue: why }],
    });
    if (assetAfter !== asset) next = withAudit(next, at, { entityType: "Asset", entityId: asset.id, entityName: assetLabel(asset), action: "Updated", changes: diffAsset(next, asset, assetAfter) });
    return next;
  });
}

// ---------------------------------------------------------------------------------------------
// Alerts (D12): only dismissals and "handled" history are stored
// ---------------------------------------------------------------------------------------------

/** Dismisses alerts. Each dismissal is one audit entry (decided Dec 12). */
export async function dismissAlerts(alerts: Alert[]): Promise<void> {
  await simulate();
  const at = now();
  update((db) => {
    const already = new Set(db.alertDismissals.map((d) => d.key));
    let next: DbState = db;
    for (const a of alerts) {
      if (already.has(a.key)) continue;
      next = {
        ...next,
        alertDismissals: [
          ...next.alertDismissals,
          { key: a.key, kind: a.kind, title: a.title, userId: actorOf(db), at },
        ],
      };
      next = withAudit(next, at, {
        entityType: a.target.type,
        entityId: a.target.id,
        entityName: a.title,
        action: "Alert dismissed",
        changes: [{ field: a.kind, oldValue: "Open", newValue: "Dismissed" }],
      });
    }
    return next;
  });
}

/**
 * Notes alerts that cleared because the situation was handled. Not logged in the audit:
 * the change that cleared them (a calibration, a paid invoice) is already logged.
 */
export function recordHandledAlerts(alerts: Alert[]): void {
  if (alerts.length === 0) return;
  const at = now();
  update((db) => ({
    ...db,
    alertHandled: [
      ...db.alertHandled,
      ...alerts.map((a) => ({ key: a.key, kind: a.kind, title: a.title, userId: actorOf(db), at })),
    ],
  }));
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

const SETTING_LABELS: Record<keyof AppSettings, string> = {
  companyName: "Company name",
  companyAddress: "Company address",
  companyLogoId: "Company logo",
  dateFormat: "Date format",
  landingTab: "Opens on",
  turMinimum: "TUR level",
  theme: "Theme",
  accent: "Accent colour",
  textScale: "Text size",
  fontFamily: "Font",
  boldText: "Bolder text",
  reduceMotion: "Reduce motion",
  dueSoonDays: "Due soon window (days)",
  accreditationWarnDays: "Accreditation expiry warning (days)",
  contractorReturnDays: "Alert when at a contractor longer than (days)",
  defaultDueDateStyle: "Default due-date style",
  reminderLeadDays: "Reminder lead time (days)",
  secondReminderDays: "Second reminder (days)",
  standardsLeadDays: "Lead time for standards (days)",
  outsideCalLeadDays: "Lead time for outside cal (days)",
  startupSummary: "Startup due summary",
  alertKindsOff: "Alert kinds turned off",
  alertPopups: "Alert pop-ups",
  alertRecentDays: "Keep handled alerts (days)",
  uncertaintyOn: "Uncertainty",
  muK: "MU coverage factor k",
  pocOn: "Guardband (PoC)",
  pocWarnLevel: "PoC warning level",
  idleAutosaveMinutes: "Autosave a run after idle (minutes)",
  pocReviewLevel: "PoC needs-review level",
  planWeeksAhead: "Plan ahead (weeks)",
  dayLimitItems: "Most items on one day",
  dayHours: "Bench hours per day",
  defaultPaymentTerms: "Default payment terms",
  invoiceDueSoonDays: "Invoice due-soon window (days)",
  currencySymbol: "Currency symbol",
  laborRatePerHour: "In-house labor rate",
  backupFolder: "Backup folder",
  backupEveryHours: "Back up every (hours)",
  backupKeep: "Automatic backups kept",
  loanDays: "Default loan length (days)",
  finalizeCheck: "Finalizing asks for",
  retentionYears: "Keep history (years)",
  lastPurgeAt: "Last history clean-up",
  emailMode: "Due notices go out",
  smtpHost: "Mail server",
  smtpPort: "Mail server port",
  smtpSecurity: "Mail server security",
  smtpUser: "Mail server user",
  smtpFrom: "Emails come from",
  noticeDays: "Notices list gauges due within (days)",
  noticeCcOwners: "Copy gauge owners on notices",
  lastNoticeAt: "Last due notices",
  label: "Gauge label",
  overviewBoxes: "Overview boxes",
  overviewByRole: "Overview boxes by role",
  apiEnabled: "Local API on",
  apiPort: "Local API port",
  apiLan: "Local API reachable from the network",
  sealedMaxAmount: "Sealed gauge time",
  sealedMaxUnit: "Sealed gauge time unit",
  maxEarlyDays: "Earliest before due (days)",
  workDays: "Work days",
  unavailableDays: "Days off",
};

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function settingText(k: keyof AppSettings, v: unknown): string {
  if (k === "workDays" && Array.isArray(v)) return v.map((d) => DAY_NAMES[d as number]).join(", ") || "none";
  if (Array.isArray(v)) return v.join(", ") || "none";
  if (k === "label" && v && typeof v === "object") {
    const l = v as LabelDesign;
    return `${l.heading || "no heading"}; ${l.fields.join(", ")}; ${l.lengthIn}" long; ${l.defaultTape}" tape${l.captions ? "" : "; no captions"}`;
  }
  if (v && typeof v === "object") return Object.entries(v).map(([a, b]) => `${a}: ${Array.isArray(b) ? b.join(", ") || "none" : String(b)}`).join("; ") || "none";
  return String(v === "" || v === undefined ? "—" : v);
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  await simulate();
  need("settings");
  const at = now();
  let saved!: AppSettings;
  update((db) => {
    saved = { ...db.settings, ...patch };
    // Never PoC without uncertainty (D8).
    if (!saved.uncertaintyOn) saved.pocOn = false;
    const changes: AuditChange[] = (Object.keys(SETTING_LABELS) as (keyof AppSettings)[])
      .filter((k) => JSON.stringify(db.settings[k]) !== JSON.stringify(saved[k]))
      .map((k) => ({
        field: SETTING_LABELS[k],
        oldValue: settingText(k, db.settings[k]),
        newValue: settingText(k, saved[k]),
      }));
    if (changes.length === 0) return db;
    return withAudit({ ...db, settings: saved }, at, {
      entityType: "Settings",
      entityId: "settings",
      entityName: "Settings",
      action: "Updated",
      changes,
    });
  });
  return saved;
}

// ---------------------------------------------------------------------------------------------
// Calibration run drafts and sessions (B8, D6 steps 6-9)
// ---------------------------------------------------------------------------------------------

export type RunDraftInput = Omit<CalibrationDraft, "id" | "sessions" | "active" | MetaKeys>;

/** Audit entry for one data-entry session: who, when, how many rows, and each row's before → after. */
function sessionAudit(db: DbState, at: string, entityId: string, entityName: string, s: RunSession, action: AuditRevision["action"]): DbState {
  const how = { Idle: "autosaved after going idle", Saved: "saved as a draft", Closed: "saved when the sheet was closed", Finalized: "finalized" }[s.endedBy];
  return withAudit(db, at, {
    entityType: "Calibration Draft",
    entityId,
    entityName,
    action,
    changes: [
      {
        field: "Data entry session",
        oldValue: `Started ${s.startedAt.slice(11, 19) || s.startedAt}`,
        newValue: `${s.rowsEdited} row${s.rowsEdited === 1 ? "" : "s"} edited by ${userName(db, s.userId)}, ${s.startedAt.slice(11, 19)}–${s.endedAt.slice(11, 19)}, ${how}`,
      },
      ...s.snapshot.map((r) => ({ field: r.point, oldValue: r.before, newValue: r.after })),
    ],
  });
}

/**
 * Saves a calibration run as a draft so it can be picked up later (one per asset). `session`, when
 * given, closes the current data-entry session and logs it.
 */
export async function saveRunDraft(input: RunDraftInput, session?: RunSession): Promise<CalibrationDraft> {
  await simulate();
  need("calibrate");
  needAsset(getState(), getState().assets.find((a) => a.id === input.assetId));
  const at = now();
  let saved!: CalibrationDraft;
  update((db) => {
    const asset = db.assets.find((a) => a.id === input.assetId);
    if (!asset) throw new DataError(`Asset ${input.assetId} not found.`);
    const existing = db.drafts.find((d) => d.active && d.assetId === input.assetId);
    const sessions = [...(existing?.sessions ?? []), ...(session && session.rowsEdited > 0 ? [session] : [])];
    saved = existing
      ? bumped({ ...existing, ...input, sessions }, at, actorOf(db))
      : { ...input, id: nextSequentialId("RUN-", db.drafts.map((d) => d.id), 1), sessions, active: true, ...created(at, actorOf(db)) };
    let next: DbState = { ...db, drafts: existing ? db.drafts.map((d) => (d.id === saved.id ? saved : d)) : [...db.drafts, saved] };
    if (!existing) {
      const t = db.templates.find((x) => x.id === input.templateId);
      next = withAudit(next, at, {
        entityType: "Calibration Draft",
        entityId: saved.id,
        entityName: assetLabel(asset),
        action: "Created",
        changes: [{ field: "Calibration started", oldValue: "—", newValue: `${t?.name ?? input.templateId} Rev ${input.templateRevision}` }],
      });
    }
    if (session && session.rowsEdited > 0) next = sessionAudit(next, at, saved.id, assetLabel(asset), session, "Updated");
    return next;
  });
  return saved;
}

/** Throws a draft away (kept as inactive history) with a reason. */
export async function discardRunDraft(draftId: string, reason: string, session?: RunSession): Promise<void> {
  await simulate();
  need("calibrate");
  const at = now();
  update((db) => {
    const d = db.drafts.find((x) => x.id === draftId);
    if (!d || !d.active) return db;
    const asset = db.assets.find((a) => a.id === d.assetId);
    const name = asset ? assetLabel(asset) : d.assetId;
    let next: DbState = {
      ...db,
      drafts: db.drafts.map((x) => (x.id === draftId ? bumped({ ...x, active: false, sessions: [...x.sessions, ...(session && session.rowsEdited > 0 ? [session] : [])] }, at, actorOf(db)) : x)),
    };
    if (session && session.rowsEdited > 0) next = sessionAudit(next, at, draftId, name, session, "Updated");
    return withAudit(next, at, {
      entityType: "Calibration Draft",
      entityId: draftId,
      entityName: name,
      action: "Deactivated",
      changes: [{ field: "Calibration discarded", oldValue: "In progress", newValue: reason || "No reason given" }],
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Needs review (D9 step 10) and notes (I2)
// ---------------------------------------------------------------------------------------------

/**
 * Marks a Needs review record as reviewed, with a note. The asset stops showing Needs review once
 * its latest record is cleared.
 */
export interface ReviewTarget {
  recordId: string;
  kind: ReviewKind;
  /** For "Used a failed standard": the standard's failed record. */
  standardRecordId?: string;
}

/**
 * Reviews one or more records with one note (Needs Review tab). Each record gets the review in its
 * list and one audit entry. Clearing "Flagged readings" also clears the record's Needs review flag,
 * and the asset's when its latest record no longer needs review.
 */
export async function reviewRecords(targets: ReviewTarget[], note: string): Promise<void> {
  await simulate();
  need("review");
  if (!note.trim()) throw new DataError("Say what you checked.");
  if (!targets.length) throw new DataError("Pick at least one item to review.");
  const at = now();
  update((db) => {
    let next = db;
    for (const t of targets) {
      const rec = next.records.find((r) => r.recordId === t.recordId);
      if (!rec) throw new DataError("That record no longer exists.");
      if (t.kind === "Flagged readings" && !rec.needsReview) continue;
      if (rec.reviews?.some((v) => v.kind === t.kind && v.standardRecordId === t.standardRecordId)) continue;
      const review: RecordReview = { kind: t.kind, standardRecordId: t.standardRecordId, by: actorOf(db), at, note: note.trim() };
      const updatedRec = bumped(
        {
          ...rec,
          reviews: [...(rec.reviews ?? []), review],
          ...(t.kind === "Flagged readings" ? { needsReview: false, reviewedBy: actorOf(db), reviewedAt: at, reviewNote: note.trim() } : {}),
        },
        at,
        actorOf(db)
      );
      const records = next.records.map((r) => (r.recordId === rec.recordId ? updatedRec : r));
      const latest = latestRecordFor(records, rec.assetId);
      const assets =
        t.kind === "Flagged readings"
          ? next.assets.map((a) => (a.id === rec.assetId && a.needsReview && !latest?.needsReview ? bumped({ ...a, needsReview: false }, at, actorOf(db)) : a))
          : next.assets;
      const std = t.standardRecordId ? next.records.find((r) => r.recordId === t.standardRecordId) : undefined;
      next = withAudit({ ...next, records, assets }, at, {
        entityType: "Calibration Record",
        entityId: rec.recordId,
        entityName: `${rec.assetId} ${rec.assetName}`,
        action: "Updated",
        changes: [
          {
            field: t.kind === "Used a failed standard" ? `Review: used ${std?.assetId ?? "a standard"} (failed ${std?.date ?? ""})` : `Review: ${t.kind.toLowerCase()}`,
            oldValue: "Needs review",
            newValue: `Reviewed: ${note.trim()}`,
          },
        ],
      });
    }
    return next;
  });
}

/** Clears a record's flagged readings (asset detail view). */
export async function markRecordReviewed(recordId: string, note: string): Promise<void> {
  return reviewRecords([{ recordId, kind: "Flagged readings" }], note);
}

/** Adds a note (phone call, email, bench note…) to any item, with an optional file. */
export async function addNote(owner: EntityRef, text: string, channel?: Note["channel"], file?: File): Promise<Note> {
  await simulate();
  if (owner.type === "Asset") needAsset(getState(), getState().assets.find((a) => a.id === owner.id));
  if (!text.trim() && !file) throw new DataError("Write the note.");
  const at = now();
  let note!: Note;
  update((db) => {
    let attachments = db.attachments;
    let attachmentId: string | undefined;
    if (file) {
      attachmentId = newId("ATT");
      putFile(attachmentId, file);
      attachments = [
        ...attachments,
        { id: attachmentId, owner, fileName: file.name, size: file.size, mimeType: file.type || undefined, kind: channel === "Email" ? "Email" : "Other", active: true, ...created(at, actorOf(db)) },
      ];
    }
    note = { id: newId("NOTE"), owner, channel, text: text.trim(), attachmentId, active: true, ...created(at, actorOf(db)) };
    return withAudit({ ...db, attachments, notes: [...db.notes, note] }, at, {
      entityType: owner.type,
      entityId: owner.id,
      entityName: owner.id,
      action: "Updated",
      changes: [{ field: `Note${channel ? ` (${channel})` : ""}`, oldValue: "—", newValue: note.text || file!.name }],
    });
  });
  return note;
}

/** Hides a note (kept in history) and logs it. */
export async function removeNote(noteId: string): Promise<void> {
  await simulate();
  const at = now();
  update((db) => {
    const n = db.notes.find((x) => x.id === noteId);
    if (!n || !n.active) return db;
    return withAudit({ ...db, notes: db.notes.map((x) => (x.id === noteId ? bumped({ ...x, active: false }, at, actorOf(db)) : x)) }, at, {
      entityType: n.owner.type,
      entityId: n.owner.id,
      entityName: n.owner.id,
      action: "Updated",
      changes: [{ field: "Note", oldValue: n.text, newValue: "Removed" }],
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Work orders (H3): a planned batch of calibrations for a day
// ---------------------------------------------------------------------------------------------

const isOpenWo = (w: WorkOrder) => w.active && w.status !== "Done" && w.status !== "Cancelled";
const lineOpen = (l: WorkOrderLine) => !l.recordId && !l.skippedReason;

/** Planned until something happens, then In progress, Done when every line has a record or a skip. */
function settleWorkOrder(w: WorkOrder): WorkOrder {
  if (w.status === "Cancelled") return w;
  if (w.lines.length && w.lines.every((l) => !lineOpen(l))) return { ...w, status: w.lines.some((l) => l.recordId) ? "Done" : "Cancelled" };
  if (w.contractorId) return { ...w, status: "In progress" };
  return { ...w, status: w.lines.some((l) => !lineOpen(l)) ? "In progress" : "Planned" };
}

/** Asset IDs that are already on another open in-house work order. */
function alreadyPlanned(db: DbState, assetIds: string[], exceptWoId?: string): string[] {
  return assetIds.filter((id) =>
    db.workOrders.some((w) => w.id !== exceptWoId && !w.contractorId && isOpenWo(w) && w.lines.some((l) => l.assetId === id && lineOpen(l)))
  );
}

function checkPlannable(db: DbState, assetIds: string[], exceptWoId?: string) {
  for (const id of assetIds) {
    const a = db.assets.find((x) => x.id === id);
    if (!a) throw new DataError(`Asset ${id} not found.`);
    if (a.lifecycle !== "Active") throw new DataError(`${id} is not active.`);
    if (a.custody === "At contractor") throw new DataError(`${id} is out at a contractor.`);
  }
  const dup = alreadyPlanned(db, assetIds, exceptWoId);
  if (dup.length) {
    const where = dup.map((id) => {
      const w = db.workOrders.find((x) => x.id !== exceptWoId && isOpenWo(x) && x.lines.some((l) => l.assetId === id && lineOpen(l)))!;
      const l = w.lines.find((x) => x.assetId === id)!;
      return `${id} (${w.number}, ${lineDate(w, l)})`;
    });
    throw new DataError(`Already on a work order: ${where.join(", ")}. Take it off that one first.`);
  }
}

export interface WorkOrderInput {
  /** The day (or first day). */
  plannedDate: string;
  assetIds: string[];
  /** Per item day, for a work order spanning several days; items not listed go on plannedDate. */
  lineDates?: Record<string, string>;
  assigneeUserId?: string;
  note?: string;
}

export async function createWorkOrder(input: WorkOrderInput): Promise<WorkOrder> {
  await simulate();
  need("workorders");
  if (!isIsoDate(input.plannedDate)) throw new DataError("Pick a date.");
  if (!input.assetIds.length) throw new DataError("Add at least one item.");
  for (const d of Object.values(input.lineDates ?? {})) if (!isIsoDate(d)) throw new DataError("Each item needs a day.");
  const ids = [...new Set(input.assetIds)];
  checkPlannable(getState(), ids);
  const at = now();
  let saved!: WorkOrder;
  update((db) => {
    saved = normalizeWoDays({
      id: newId("WO"),
      number: nextSequentialId(`WO-${input.plannedDate.slice(0, 4)}-`, db.workOrders.map((w) => w.number)),
      plannedDate: input.plannedDate,
      assigneeUserId: input.assigneeUserId ?? actorOf(db),
      status: "Planned",
      lines: ids.map((assetId) => (input.lineDates?.[assetId] ? { assetId, plannedDate: input.lineDates[assetId] } : { assetId })),
      note: input.note?.trim() || undefined,
      active: true,
      ...created(at, actorOf(db)),
    } as WorkOrder);
    return withAudit({ ...db, workOrders: [...db.workOrders, saved] }, at, {
      entityType: "Work Order",
      entityId: saved.id,
      entityName: saved.number,
      action: "Created",
      changes: [
        { field: "Planned date", oldValue: "—", newValue: saved.endDate ? `${saved.plannedDate} to ${saved.endDate}` : saved.plannedDate },
        { field: "Items", oldValue: "—", newValue: ids.join(", ") },
        { field: "Assigned to", oldValue: "—", newValue: userNameOf(db, saved.assigneeUserId) },
      ],
    });
  });
  return saved;
}

const userNameOf = (db: DbState, id?: string) => db.users.find((u) => u.id === id)?.name ?? "—";

export interface WorkOrderPatch {
  /** Moves the whole work order: every line keeps its place relative to the first day. */
  plannedDate?: string;
  /** Per item day (moves items between days of a multi-day work order). */
  lineDates?: Record<string, string>;
  assigneeUserId?: string;
  note?: string;
  addAssetIds?: string[];
  removeAssetIds?: string[];
  /** New line order (asset IDs); lines not listed keep their place at the end. */
  order?: string[];
}

export async function updateWorkOrder(id: string, patch: WorkOrderPatch): Promise<void> {
  await simulate();
  need("workorders");
  const db0 = getState();
  const w0 = db0.workOrders.find((w) => w.id === id);
  if (!w0) throw new DataError("That work order no longer exists.");
  if (!isOpenWo(w0)) throw new DataError(`${w0.number} is ${w0.status.toLowerCase()} and can't be changed.`);
  const add = (patch.addAssetIds ?? []).filter((a) => !w0.lines.some((l) => l.assetId === a));
  if (add.length) checkPlannable(db0, add, id);
  for (const r of patch.removeAssetIds ?? []) {
    const l = w0.lines.find((x) => x.assetId === r);
    if (l?.recordId) throw new DataError(`${r} is already calibrated on this work order and stays on it.`);
  }
  if (patch.plannedDate !== undefined && !isIsoDate(patch.plannedDate)) throw new DataError("Pick a date.");
  for (const [a, d] of Object.entries(patch.lineDates ?? {})) {
    if (!isIsoDate(d)) throw new DataError("Each item needs a day.");
    const l = w0.lines.find((x) => x.assetId === a);
    if (l?.recordId && lineDate(w0, l) !== d) throw new DataError(`${a} is already calibrated and stays on its day.`);
  }
  const at = now();
  update((db) => {
    const w = db.workOrders.find((x) => x.id === id)!;
    // Moving the whole work order shifts every line by the same number of days.
    const shift = patch.plannedDate !== undefined && patch.plannedDate !== w.plannedDate ? Math.round((Date.parse(patch.plannedDate) - Date.parse(w.plannedDate)) / 864e5) : 0;
    const dayOf = (l: { assetId: string; plannedDate?: string }) => patch.lineDates?.[l.assetId] ?? (shift ? addDaysPlan(lineDate(w, l), shift) : lineDate(w, l));
    let lines = w.lines
      .filter((l) => !(patch.removeAssetIds ?? []).includes(l.assetId))
      .map((l) => (l.recordId ? { ...l, plannedDate: lineDate(w, l) } : { ...l, plannedDate: dayOf(l) }))
      .concat(add.map((assetId) => ({ assetId, plannedDate: patch.lineDates?.[assetId] ?? patch.plannedDate ?? w.plannedDate })));
    if (patch.order) {
      const pos = (a: string) => {
        const i = patch.order!.indexOf(a);
        return i < 0 ? 1e9 : i;
      };
      lines = [...lines].sort((a, b) => pos(a.assetId) - pos(b.assetId));
    }
    if (!lines.length) throw new DataError("A work order needs at least one item. Cancel it instead.");
    const after = settleWorkOrder(
      bumped(
        normalizeWoDays({
          ...w,
          lines,
          assigneeUserId: patch.assigneeUserId ?? w.assigneeUserId,
          note: patch.note !== undefined ? patch.note.trim() || undefined : w.note,
        }),
        at,
        actorOf(db)
      )
    );
    const changes: AuditChange[] = [];
    const span = (x: WorkOrder) => (x.endDate ? `${x.plannedDate} to ${x.endDate}` : x.plannedDate);
    if (span(after) !== span(w)) changes.push({ field: "Planned date", oldValue: span(w), newValue: span(after) });
    const moved = after.lines.filter((l) => {
      const before = w.lines.find((x) => x.assetId === l.assetId);
      return before && lineDate(w, before) !== lineDate(after, l);
    });
    if (moved.length && !shift)
      changes.push({
        field: "Days",
        oldValue: moved.map((l) => `${l.assetId} ${lineDate(w, w.lines.find((x) => x.assetId === l.assetId)!)}`).join(", "),
        newValue: moved.map((l) => `${l.assetId} ${lineDate(after, l)}`).join(", "),
      });
    if (after.assigneeUserId !== w.assigneeUserId) changes.push({ field: "Assigned to", oldValue: userNameOf(db, w.assigneeUserId), newValue: userNameOf(db, after.assigneeUserId) });
    if ((after.note ?? "") !== (w.note ?? "")) changes.push({ field: "Note", oldValue: w.note || "—", newValue: after.note || "—" });
    if (add.length) changes.push({ field: "Items added", oldValue: "—", newValue: add.join(", ") });
    const removed = (patch.removeAssetIds ?? []).filter((r) => w.lines.some((l) => l.assetId === r));
    if (removed.length) changes.push({ field: "Items removed", oldValue: removed.join(", "), newValue: "—" });
    if (patch.order && lines.map((l) => l.assetId).join() !== w.lines.map((l) => l.assetId).join() && !add.length && !removed.length)
      changes.push({ field: "Order", oldValue: w.lines.map((l) => l.assetId).join(", "), newValue: lines.map((l) => l.assetId).join(", ") });
    if (!changes.length) return db;
    return withAudit({ ...db, workOrders: db.workOrders.map((x) => (x.id === id ? after : x)) }, at, {
      entityType: "Work Order",
      entityId: id,
      entityName: w.number,
      action: "Updated",
      changes,
    });
  });
}

/** Marks a line skipped with a reason (it won't be done on this work order). */
export async function skipWorkOrderLine(id: string, assetId: string, reason: string): Promise<void> {
  await simulate();
  need("workorders", "calibrate");
  if (!reason.trim()) throw new DataError("Say why it's skipped.");
  const at = now();
  update((db) => {
    const w = db.workOrders.find((x) => x.id === id);
    if (!w) throw new DataError("That work order no longer exists.");
    const l = w.lines.find((x) => x.assetId === assetId);
    if (!l) throw new DataError(`${assetId} isn't on ${w.number}.`);
    if (l.recordId) throw new DataError(`${assetId} is already calibrated.`);
    const after = settleWorkOrder(
      bumped({ ...w, lines: w.lines.map((x) => (x.assetId === assetId ? { ...x, skippedReason: reason.trim() } : x)) }, at, actorOf(db))
    );
    return withAudit({ ...db, workOrders: db.workOrders.map((x) => (x.id === id ? after : x)) }, at, {
      entityType: "Work Order",
      entityId: id,
      entityName: w.number,
      action: "Updated",
      changes: [
        { field: `Skipped ${assetId}`, oldValue: "Planned", newValue: reason.trim() },
        ...(after.status !== w.status ? [{ field: "Status", oldValue: w.status, newValue: after.status }] : []),
      ],
    });
  });
}

/** Cancels a work order: open lines are skipped with the reason; lines already done stay done. */
export async function cancelWorkOrder(id: string, reason: string): Promise<void> {
  await simulate();
  need("workorders");
  if (!reason.trim()) throw new DataError("Say why it's cancelled.");
  const at = now();
  update((db) => {
    const w = db.workOrders.find((x) => x.id === id);
    if (!w) throw new DataError("That work order no longer exists.");
    if (!isOpenWo(w)) throw new DataError(`${w.number} is already ${w.status.toLowerCase()}.`);
    if (w.contractorId) throw new DataError("This work order belongs to a send-out. Cancel the send-out lines instead.");
    const lines = w.lines.map((l) => (lineOpen(l) ? { ...l, skippedReason: `Work order cancelled: ${reason.trim()}` } : l));
    const after = bumped(
      { ...w, lines, cancelledReason: reason.trim(), status: lines.some((l) => l.recordId) ? ("Done" as const) : ("Cancelled" as const) },
      at,
      actorOf(db)
    );
    return withAudit({ ...db, workOrders: db.workOrders.map((x) => (x.id === id ? after : x)) }, at, {
      entityType: "Work Order",
      entityId: id,
      entityName: w.number,
      action: "Deactivated",
      changes: [{ field: "Status", oldValue: w.status, newValue: `${after.status}: ${reason.trim()}` }],
    });
  });
}

/**
 * Inside an update: links a new record to the open in-house work order holding the asset (the
 * earliest planned one), and settles that work order. Returns the work order ID, if any.
 */
function linkRecordToWorkOrder(db: DbState, assetId: string, recordId: string, at: string): [DbState, string | undefined] {
  const w = db.workOrders
    .filter((x) => !x.contractorId && isOpenWo(x) && x.lines.some((l) => l.assetId === assetId && lineOpen(l)))
    .sort((a, b) => lineDate(a, a.lines.find((l) => l.assetId === assetId)!).localeCompare(lineDate(b, b.lines.find((l) => l.assetId === assetId)!)))[0];
  if (!w) return [db, undefined];
  const after = settleWorkOrder(bumped({ ...w, lines: w.lines.map((l) => (l.assetId === assetId && lineOpen(l) ? { ...l, recordId } : l)) }, at, actorOf(db)));
  const next = withAudit({ ...db, workOrders: db.workOrders.map((x) => (x.id === w.id ? after : x)) }, at, {
    entityType: "Work Order",
    entityId: w.id,
    entityName: w.number,
    action: "Updated",
    changes: [
      { field: `Calibrated ${assetId}`, oldValue: "Planned", newValue: recordId },
      ...(after.status !== w.status ? [{ field: "Status", oldValue: w.status, newValue: after.status }] : []),
    ],
  });
  return [next, w.id];
}

/** Inside an update: an asset made inactive drops out of open work orders (skipped with the reason). */
function dropFromWorkOrders(db: DbState, assetId: string, reason: string, at: string): DbState {
  let next = db;
  for (const w of db.workOrders) {
    if (w.contractorId || !isOpenWo(w) || !w.lines.some((l) => l.assetId === assetId && lineOpen(l))) continue;
    const after = settleWorkOrder(
      bumped({ ...w, lines: w.lines.map((l) => (l.assetId === assetId && lineOpen(l) ? { ...l, skippedReason: reason } : l)) }, at, actorOf(db))
    );
    next = withAudit({ ...next, workOrders: next.workOrders.map((x) => (x.id === w.id ? after : x)) }, at, {
      entityType: "Work Order",
      entityId: w.id,
      entityName: w.number,
      action: "Updated",
      changes: [{ field: `Skipped ${assetId}`, oldValue: "Planned", newValue: reason }],
    });
  }
  return next;
}

// ---------------------------------------------------------------------------------------------
// Managed lists in Settings (I3, D8): departments, people, accreditations, users
// ---------------------------------------------------------------------------------------------

type ListName = "departments" | "people" | "accreditations" | "users";
const LIST_META: Record<ListName, { entity: EntityType; prefix: string; noun: string }> = {
  departments: { entity: "Department", prefix: "DEP-", noun: "department" },
  people: { entity: "Person", prefix: "PER-", noun: "person" },
  accreditations: { entity: "Accreditation", prefix: "ACC-", noun: "accreditation" },
  users: { entity: "User", prefix: "USR-", noun: "user" },
};

interface ListEntryBase extends Meta {
  id: string;
  name: string;
  active: boolean;
}

/** Field label and display text for the extra fields each list has. */
function listFieldText(db: DbState, key: string, value: unknown): [string, string] {
  const v = value === undefined || value === null || value === "" ? "—" : String(value);
  switch (key) {
    case "headPersonId":
      return ["Head", value ? db.people.find((p) => p.id === value)?.name ?? v : "—"];
    case "departmentId":
      return ["Department", value ? db.departments.find((d) => d.id === value)?.name ?? v : "—"];
    case "personId":
      return ["Owns gauges as", value ? db.people.find((p) => p.id === value)?.name ?? v : "—"];
    case "roleId":
      return ["Role", value ? db.roles.find((r) => r.id === value)?.name ?? v : "—"];
    case "email":
      return ["Email", v];
    case "employeeNo":
      return ["Employee number", v];
    case "code":
      return ["Code", v];
    default:
      return [key, v];
  }
}

/**
 * Adds (id null) or edits one entry of a managed list. Names must be unique in the list (ignoring
 * case); extra fields are list-specific (head person, department, email, linked person).
 */
async function saveListEntry<T extends ListEntryBase>(list: ListName, id: string | null, name: string, extra: Partial<T>): Promise<string> {
  await simulate();
  need(list === "users" ? "users" : "lists");
  const meta = LIST_META[list];
  const clean = name.trim();
  if (!clean) throw new DataError(`Give the ${meta.noun} a name.`);
  const items = getState()[list] as unknown as T[];
  const dup = items.find((x) => x.id !== id && x.name.trim().toLowerCase() === clean.toLowerCase());
  if (dup) throw new DataError(`There's already a${/^[aeiou]/.test(meta.noun) ? "n" : ""} ${meta.noun} called "${dup.name}"${dup.active ? "" : " (inactive; make it active instead)"}.`);
  if (id && !items.some((x) => x.id === id)) throw new DataError(`That ${meta.noun} no longer exists.`);
  const at = now();
  let savedId = id ?? "";
  update((db) => {
    const cur = db[list] as unknown as T[];
    if (!id) {
      savedId = nextSequentialId(meta.prefix, cur.map((x) => x.id), 1);
      const entry = { id: savedId, name: clean, active: true, ...extra, ...created(at, actorOf(db)) } as unknown as T;
      const changes: AuditChange[] = [{ field: "Name", oldValue: "—", newValue: clean }];
      for (const [k, v] of Object.entries(extra)) {
        if (v === undefined || v === "" || k === "role") continue;
        const [field, text] = listFieldText(db, k, v);
        changes.push({ field, oldValue: "—", newValue: text });
      }
      return withAudit({ ...db, [list]: [...cur, entry] } as DbState, at, {
        entityType: meta.entity,
        entityId: savedId,
        entityName: clean,
        action: "Created",
        changes,
      });
    }
    const before = cur.find((x) => x.id === id)!;
    const after = bumped({ ...before, ...extra, name: clean } as T, at, actorOf(db));
    const changes: AuditChange[] = [];
    if (before.name !== clean) changes.push({ field: "Name", oldValue: before.name, newValue: clean });
    for (const k of Object.keys(extra)) {
      const b = (before as unknown as Record<string, unknown>)[k];
      const a = (after as unknown as Record<string, unknown>)[k];
      if ((b ?? "") === (a ?? "")) continue;
      const [field, oldText] = listFieldText(db, k, b);
      changes.push({ field, oldValue: oldText, newValue: listFieldText(db, k, a)[1] });
    }
    if (!changes.length) return db;
    return withAudit({ ...db, [list]: cur.map((x) => (x.id === id ? after : x)) } as DbState, at, {
      entityType: meta.entity,
      entityId: id,
      entityName: clean,
      action: "Updated",
      changes,
    });
  });
  return savedId;
}

/** Makes a list entry inactive (hidden from pickers; things using it keep it) or active again. */
async function setListEntryActive(list: ListName, id: string, active: boolean, reason?: string): Promise<void> {
  await simulate();
  need(list === "users" ? "users" : "lists");
  const meta = LIST_META[list];
  const db0 = getState();
  const entry = (db0[list] as unknown as ListEntryBase[]).find((x) => x.id === id);
  if (!entry) throw new DataError(`That ${meta.noun} no longer exists.`);
  if (entry.active === active) return;
  if (list === "users" && !active) {
    if (id === actorOf(db0)) throw new DataError("You can't make yourself inactive. Switch to another user first.");
    if (db0.users.filter((u) => u.active).length <= 1) throw new DataError("At least one user has to stay active.");
    keepsAnAdmin({ ...db0, users: db0.users.map((u) => (u.id === id ? { ...u, active: false } : u)) });
  }
  const at = now();
  update((db) => {
    const cur = db[list] as unknown as ListEntryBase[];
    return withAudit({ ...db, [list]: cur.map((x) => (x.id === id ? bumped({ ...x, active } as ListEntryBase, at, actorOf(db)) : x)) } as DbState, at, {
      entityType: meta.entity,
      entityId: id,
      entityName: entry.name,
      action: active ? "Reactivated" : "Deactivated",
      changes: [{ field: "Status", oldValue: active ? "Inactive" : "Active", newValue: active ? "Active" : `Inactive${reason?.trim() ? `: ${reason.trim()}` : ""}` }],
    });
  });
}

export const saveDepartment = (id: string | null, v: { name: string; headPersonId?: string; email?: string }) =>
  saveListEntry<Department>("departments", id, v.name, { headPersonId: v.headPersonId || undefined, email: v.email?.trim() || undefined });
export const setDepartmentActive = (id: string, active: boolean) => setListEntryActive("departments", id, active);

export const savePerson = (id: string | null, v: { name: string; departmentId?: string; email?: string }) =>
  saveListEntry<Person>("people", id, v.name, { departmentId: v.departmentId || undefined, email: v.email?.trim() || undefined });
export const setPersonActive = (id: string, active: boolean) => setListEntryActive("people", id, active);

export const saveAccreditation = (id: string | null, v: { name: string }) => saveListEntry<Accreditation>("accreditations", id, v.name, {});
export const setAccreditationActive = (id: string, active: boolean) => setListEntryActive("accreditations", id, active);

/** Adds or edits a user: name, role, linked person (gauges they own) and department. */
export async function saveUser(id: string | null, v: { name: string; roleId?: string; personId?: string; departmentId?: string }): Promise<string> {
  const db0 = getState();
  const roleId = v.roleId || (id ? db0.users.find((u) => u.id === id)?.roleId : undefined) || "ROLE-3";
  const role = db0.roles.find((r) => r.id === roleId);
  if (!role) throw new DataError("Pick a role for the user.");
  if (!role.active) throw new DataError(`The ${role.name} role is inactive.`);
  if (id) keepsAnAdmin({ ...db0, users: db0.users.map((u) => (u.id === id ? { ...u, roleId } : u)) });
  return saveListEntry<User>("users", id, v.name, {
    roleId,
    personId: v.personId || undefined,
    departmentId: v.departmentId || undefined,
  });
}

/**
 * Someone must always be able to manage users, or no one could ever change roles again: an active
 * user, with a password if anyone has one, whose active role has the "users" permission.
 */
function keepsAnAdmin(db: DbState): void {
  const ok = db.users.some((u) => u.active && can(db, "users", u.id));
  if (!ok) throw new DataError("At least one active user has to keep the Users and roles permission, or no one could manage users again.");
}

const scopeLabel: Record<DataScope, string> = { all: "All assets", department: "Their department", mine: "Assigned to them" };
const permText = (ps: Permission[]) =>
  ps.length ? PERMISSIONS.filter((p) => ps.includes(p.id)).map((p) => p.label).join(", ") : "None (view only)";

/** Adds (id null) or changes a role: its name, what it can change and which assets it sees. */
export async function saveRole(id: string | null, v: { name: string; description?: string; permissions: Permission[]; scope: DataScope }): Promise<string> {
  await simulate();
  need("users");
  const name = v.name.trim();
  if (!name) throw new DataError("Give the role a name.");
  const db0 = getState();
  const dup = db0.roles.find((r) => r.id !== id && r.name.trim().toLowerCase() === name.toLowerCase());
  if (dup) throw new DataError(`There's already a role called "${dup.name}".`);
  const perms = PERMISSIONS.map((p) => p.id).filter((p) => v.permissions.includes(p));
  if (!["all", "department", "mine"].includes(v.scope)) throw new DataError("Pick which assets the role sees.");
  const before = id ? db0.roles.find((r) => r.id === id) : undefined;
  if (id && !before) throw new DataError("That role no longer exists.");
  const at = now();
  const savedId = id ?? nextSequentialId("ROLE-", db0.roles.map((r) => r.id), 1);
  const fields = { name, description: v.description?.trim() || undefined, permissions: perms, scope: v.scope, offered: ALL_PERMISSIONS };
  if (before) keepsAnAdmin({ ...db0, roles: db0.roles.map((r) => (r.id === id ? { ...r, ...fields } : r)) });
  update((db) => {
    if (!before) {
      const role: Role = { id: savedId, ...fields, active: true, ...created(at, actorOf(db)) };
      return withAudit({ ...db, roles: [...db.roles, role] }, at, {
        entityType: "Role",
        entityId: savedId,
        entityName: name,
        action: "Created",
        changes: [
          { field: "Can change", oldValue: "—", newValue: permText(perms) },
          { field: "Sees", oldValue: "—", newValue: scopeLabel[v.scope] },
        ],
      });
    }
    const changes: AuditChange[] = [];
    if (before.name !== name) changes.push({ field: "Name", oldValue: before.name, newValue: name });
    if ((before.description ?? "") !== (fields.description ?? "")) changes.push({ field: "Description", oldValue: before.description || "—", newValue: fields.description || "—" });
    const added = perms.filter((p) => !before.permissions.includes(p));
    const removed = before.permissions.filter((p) => !perms.includes(p));
    if (added.length) changes.push({ field: "Permissions added", oldValue: "—", newValue: permText(added) });
    if (removed.length) changes.push({ field: "Permissions removed", oldValue: permText(removed), newValue: "—" });
    if (before.scope !== v.scope) changes.push({ field: "Sees", oldValue: scopeLabel[before.scope], newValue: scopeLabel[v.scope] });
    if (!changes.length) return db;
    const after = bumped({ ...before, ...fields }, at, actorOf(db));
    return withAudit({ ...db, roles: db.roles.map((r) => (r.id === id ? after : r)) }, at, {
      entityType: "Role",
      entityId: savedId,
      entityName: name,
      action: "Updated",
      changes,
    });
  });
  return savedId;
}

/** Makes a role inactive (only when no active user has it) or active again. */
export async function setRoleActive(id: string, active: boolean): Promise<void> {
  await simulate();
  need("users");
  const db0 = getState();
  const role = db0.roles.find((r) => r.id === id);
  if (!role) throw new DataError("That role no longer exists.");
  if (role.active === active) return;
  if (!active) {
    const using = db0.users.filter((u) => u.active && u.roleId === id);
    if (using.length) throw new DataError(`${using.length} active user${using.length === 1 ? " has" : "s have"} this role (${using.map((u) => u.name).join(", ")}). Give them another role first.`);
  }
  const at = now();
  update((db) =>
    withAudit({ ...db, roles: db.roles.map((r) => (r.id === id ? bumped({ ...r, active }, at, actorOf(db)) : r)) }, at, {
      entityType: "Role",
      entityId: id,
      entityName: role.name,
      action: active ? "Reactivated" : "Deactivated",
      changes: [{ field: "Status", oldValue: active ? "Inactive" : "Active", newValue: active ? "Active" : "Inactive" }],
    })
  );
}

/**
 * Sets or removes a user's sign-in password. Anyone can change their own; changing someone
 * else's needs the Users and roles permission. The password itself is never logged.
 */
export async function setUserPassword(userId: string, password: string | null): Promise<void> {
  await simulate();
  const db0 = getState();
  if (userId !== actorOf(db0)) need("users");
  const u = db0.users.find((x) => x.id === userId);
  if (!u) throw new DataError("That user no longer exists.");
  if (password !== null) {
    const problem = passwordProblem(password);
    if (problem) throw new DataError(problem);
  }
  const had = hasPassword(userId);
  await storePassword(userId, password);
  const at = now();
  update((db) =>
    withAudit(db, at, {
      entityType: "User",
      entityId: userId,
      entityName: u.name,
      action: "Updated",
      changes: [{ field: "Password", oldValue: had ? "Set" : "None", newValue: password === null ? "Removed" : had ? "Changed" : "Set" }],
    })
  );
}

export const setUserActive = (id: string, active: boolean) => setListEntryActive("users", id, active);

/** Sets (or with null, removes) the logo printed on certificates. PNG or JPEG, up to 2 MB. */
export async function setCompanyLogo(file: File | null): Promise<void> {
  await simulate();
  need("settings");
  if (file) {
    if (!/^image\/(png|jpeg)$/.test(file.type)) throw new DataError("Use a PNG or JPEG image for the logo.");
    if (file.size > 2 * 1024 * 1024) throw new DataError("The logo must be 2 MB or smaller.");
  }
  const at = now();
  update((db) => {
    const old = db.attachments.find((a) => a.id === db.settings.companyLogoId);
    let attachments = old ? db.attachments.map((a) => (a.id === old.id ? bumped({ ...a, active: false }, at, actorOf(db)) : a)) : db.attachments;
    let logoId: string | undefined;
    if (file) {
      const att: Attachment = {
        id: newId("ATT"),
        owner: { type: "Settings", id: "company" },
        fileName: file.name,
        size: file.size,
        mimeType: file.type,
        kind: "Other",
        note: "Company logo",
        active: true,
        ...created(at, actorOf(db)),
      };
      putFile(att.id, file);
      attachments = [...attachments, att];
      logoId = att.id;
    }
    return withAudit({ ...db, attachments, settings: { ...db.settings, companyLogoId: logoId } }, at, {
      entityType: "Settings",
      entityId: "settings",
      entityName: "Settings",
      action: "Updated",
      changes: [{ field: "Company logo", oldValue: old?.fileName ?? "—", newValue: file?.name ?? "—" }],
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Purchasing (Part F): purchase orders and invoices. Record keeping only: nothing here pays anyone.
// Nothing is deleted: a cancelled PO or a void invoice stays, marked inactive.
// ---------------------------------------------------------------------------------------------

export interface PoLineInput {
  kind: PoLineKind;
  description: string;
  qty: number;
  unitPriceCents: number;
  assetId?: string;
  sendOutId?: string;
  replacesAssetId?: string;
}

export interface PoInput {
  vendorId: string;
  orderDate: string;
  lines: PoLineInput[];
  notes?: string;
}

const money = (c: number) => formatMoney(c, getState().settings.currencySymbol);
const lineText = (l: Pick<PoLine, "qty" | "description" | "unitPriceCents">) => `${l.qty} × ${l.description} @ ${money(l.unitPriceCents)}`;

function checkPoLines(db: DbState, lines: PoLineInput[]) {
  if (!lines.length) throw new DataError("Add at least one line.");
  lines.forEach((l, i) => {
    const n = `Line ${i + 1}`;
    if (!l.description.trim()) throw new DataError(`${n}: describe what it's for.`);
    if (!(Number.isFinite(l.qty) && l.qty > 0)) throw new DataError(`${n}: quantity must be more than 0.`);
    if (!(Number.isInteger(l.unitPriceCents) && l.unitPriceCents >= 0)) throw new DataError(`${n}: enter a price.`);
    if (l.assetId && !db.assets.some((a) => a.id === l.assetId)) throw new DataError(`${n}: asset ${l.assetId} not found.`);
  });
}

/** PO-2026-1001: by the order date's year. */
function newPo(db: DbState, input: PoInput, at: string): PurchaseOrder {
  return {
    id: newId("PO"),
    number: nextSequentialId(`PO-${input.orderDate.slice(0, 4)}-`, db.purchaseOrders.map((p) => p.number)),
    vendorId: input.vendorId,
    orderDate: input.orderDate,
    status: "Open",
    lines: input.lines.map((l) => ({
      id: newId("POL"),
      kind: l.kind,
      description: l.description.trim(),
      qty: l.qty,
      unitPriceCents: l.unitPriceCents,
      assetId: l.assetId || undefined,
      sendOutId: l.sendOutId,
      replacesAssetId: l.replacesAssetId,
      receivedQty: 0,
    })),
    notes: input.notes?.trim() || undefined,
    active: true,
    ...created(at, actorOf(db)),
  };
}

function poCreatedAudit(db: DbState, po: PurchaseOrder, at: string, extra: AuditChange[] = []): DbState {
  const vendor = db.contractors.find((c) => c.id === po.vendorId)?.name ?? po.vendorId;
  return withAudit(db, at, {
    entityType: "Purchase Order",
    entityId: po.id,
    entityName: po.number,
    action: "Created",
    changes: [
      { field: "Vendor", oldValue: "—", newValue: vendor },
      { field: "Order date", oldValue: "—", newValue: po.orderDate },
      ...po.lines.map((l, i) => ({ field: `Line ${i + 1}${l.assetId ? ` (${l.assetId})` : ""}`, oldValue: "—", newValue: lineText(l) })),
      { field: "Total", oldValue: "—", newValue: money(poOrderedCents(po)) },
      ...extra,
    ],
  });
}

export async function createPurchaseOrder(input: PoInput): Promise<PurchaseOrder> {
  await simulate();
  need("purchasing");
  const db0 = getState();
  const vendor = db0.contractors.find((c) => c.id === input.vendorId && c.active);
  if (!vendor) throw new DataError("Pick an active vendor.");
  if (!isIsoDate(input.orderDate)) throw new DataError("Enter the order date.");
  checkPoLines(db0, input.lines);
  const at = now();
  let po!: PurchaseOrder;
  update((db) => {
    po = newPo(db, input, at);
    return poCreatedAudit({ ...db, purchaseOrders: [...db.purchaseOrders, po] }, po, at);
  });
  return po;
}

/** Edits a PO's notes and its lines that haven't been received (received lines stay as they are). */
export async function updatePurchaseOrder(id: string, patch: { notes?: string; lines?: (PoLineInput & { id?: string })[] }): Promise<void> {
  await simulate();
  need("purchasing");
  const db0 = getState();
  const po0 = db0.purchaseOrders.find((p) => p.id === id);
  if (!po0) throw new DataError("That PO no longer exists.");
  if (po0.status === "Closed" || po0.status === "Cancelled") throw new DataError(`${po0.number} is ${po0.status.toLowerCase()} and can't be changed.`);
  if (patch.lines) {
    checkPoLines(db0, patch.lines);
    for (const l of po0.lines)
      if (l.receivedQty > 0) {
        const kept = patch.lines.find((x) => x.id === l.id);
        if (!kept || kept.qty < l.receivedQty || kept.unitPriceCents !== l.unitPriceCents || kept.description.trim() !== l.description)
          throw new DataError(`"${l.description}" has been received, so it can't be removed or repriced.`);
      }
  }
  const at = now();
  update((db) => {
    const po = db.purchaseOrders.find((p) => p.id === id)!;
    const lines: PoLine[] = patch.lines
      ? patch.lines.map((l) => {
          const old = po.lines.find((x) => x.id === l.id);
          return {
            ...(old ?? { id: newId("POL"), receivedQty: 0 }),
            kind: l.kind,
            description: l.description.trim(),
            qty: l.qty,
            unitPriceCents: l.unitPriceCents,
            assetId: l.assetId || undefined,
            sendOutId: l.sendOutId ?? old?.sendOutId,
            replacesAssetId: l.replacesAssetId ?? old?.replacesAssetId,
          };
        })
      : po.lines;
    const after = bumped({ ...po, lines, notes: patch.notes !== undefined ? patch.notes.trim() || undefined : po.notes }, at, actorOf(db));
    after.status = poStatusFromLines(after);
    const changes: AuditChange[] = [];
    if ((after.notes ?? "") !== (po.notes ?? "")) changes.push({ field: "Notes", oldValue: po.notes || "—", newValue: after.notes || "—" });
    const before = po.lines.map(lineText).join("; ");
    const now2 = after.lines.map(lineText).join("; ");
    if (before !== now2) changes.push({ field: "Lines", oldValue: before, newValue: now2 }, { field: "Total", oldValue: money(poOrderedCents(po)), newValue: money(poOrderedCents(after)) });
    if (!changes.length) return db;
    return withAudit({ ...db, purchaseOrders: db.purchaseOrders.map((p) => (p.id === id ? after : p)) }, at, {
      entityType: "Purchase Order",
      entityId: id,
      entityName: po.number,
      action: "Updated",
      changes,
    });
  });
}

/** Inside an update: receives quantities on PO lines and settles the PO's status. */
function receivePoLinesIn(db: DbState, poId: string, items: { lineId: string; qty: number }[], date: string, at: string, note?: string): DbState {
  const po = db.purchaseOrders.find((p) => p.id === poId)!;
  const lines = po.lines.map((l) => {
    const it = items.find((x) => x.lineId === l.id);
    return it ? { ...l, receivedQty: Math.min(l.qty, l.receivedQty + it.qty), receivedAt: date } : l;
  });
  const after = bumped({ ...po, lines }, at, actorOf(db));
  after.status = poStatusFromLines(after);
  return withAudit({ ...db, purchaseOrders: db.purchaseOrders.map((p) => (p.id === poId ? after : p)) }, at, {
    entityType: "Purchase Order",
    entityId: po.id,
    entityName: po.number,
    action: "Updated",
    changes: [
      ...items.map((it) => {
        const l = po.lines.find((x) => x.id === it.lineId)!;
        return { field: `Received${l.assetId ? ` (${l.assetId})` : ""}`, oldValue: `${l.receivedQty} of ${l.qty}`, newValue: `${Math.min(l.qty, l.receivedQty + it.qty)} of ${l.qty} on ${date}${note ? ` · ${note}` : ""}` };
      }),
      ...(after.status !== po.status ? [{ field: "Status", oldValue: po.status, newValue: after.status }] : []),
    ],
  });
}

/**
 * Receiving (Part F step 4): ticks off what arrived. An outside-cal line tied to a send-out is
 * received by checking that asset back in from the contractor instead, so the two never disagree.
 */
export async function receivePurchaseOrder(id: string, items: { lineId: string; qty: number }[], date: string): Promise<void> {
  await simulate();
  need("purchasing");
  const po = getState().purchaseOrders.find((p) => p.id === id);
  if (!po) throw new DataError("That PO no longer exists.");
  if (po.status === "Closed" || po.status === "Cancelled") throw new DataError(`${po.number} is ${po.status.toLowerCase()}.`);
  if (!isIsoDate(date)) throw new DataError("Enter the date it arrived.");
  const real = items.filter((i) => i.qty > 0);
  if (!real.length) throw new DataError("Tick at least one line that arrived.");
  for (const it of real) {
    const l = po.lines.find((x) => x.id === it.lineId);
    if (!l) throw new DataError("That line is no longer on the PO.");
    if (l.sendOutId) throw new DataError(`${l.assetId} is received by checking it back in from the contractor.`);
    if (l.receivedQty + it.qty > l.qty) throw new DataError(`"${l.description}": only ${l.qty - l.receivedQty} still to come.`);
  }
  const at = now();
  update((db) => receivePoLinesIn(db, id, real, date, at));
}

/** Nothing more is expected (a short shipment accepted, say). */
export async function closePurchaseOrder(id: string, reason: string): Promise<void> {
  await simulate();
  need("purchasing");
  if (!reason.trim()) throw new DataError("Say why it's being closed.");
  const at = now();
  update((db) => {
    const po = db.purchaseOrders.find((p) => p.id === id);
    if (!po) throw new DataError("That PO no longer exists.");
    if (po.status === "Closed" || po.status === "Cancelled") throw new DataError(`${po.number} is already ${po.status.toLowerCase()}.`);
    const after = bumped({ ...po, status: "Closed" as const, cancelledReason: reason.trim() }, at, actorOf(db));
    return withAudit({ ...db, purchaseOrders: db.purchaseOrders.map((p) => (p.id === id ? after : p)) }, at, {
      entityType: "Purchase Order",
      entityId: id,
      entityName: po.number,
      action: "Updated",
      changes: [{ field: "Status", oldValue: po.status, newValue: `Closed: ${reason.trim()}` }],
    });
  });
}

/** Cancels a PO that hasn't had anything received. It stays, marked inactive. */
export async function cancelPurchaseOrder(id: string, reason: string): Promise<void> {
  await simulate();
  need("purchasing");
  if (!reason.trim()) throw new DataError("Say why it's being cancelled.");
  const at = now();
  update((db) => {
    const po = db.purchaseOrders.find((p) => p.id === id);
    if (!po) throw new DataError("That PO no longer exists.");
    if (po.lines.some((l) => l.receivedQty > 0)) throw new DataError(`Part of ${po.number} has been received. Close it instead.`);
    if (po.status === "Cancelled") throw new DataError(`${po.number} is already cancelled.`);
    if (db.invoices.some((i) => i.purchaseOrderId === id && i.active && i.status !== "Void")) throw new DataError(`${po.number} has invoices. Void them first.`);
    const after = bumped({ ...po, status: "Cancelled" as const, active: false, cancelledReason: reason.trim() }, at, actorOf(db));
    return withAudit({ ...db, purchaseOrders: db.purchaseOrders.map((p) => (p.id === id ? after : p)) }, at, {
      entityType: "Purchase Order",
      entityId: id,
      entityName: po.number,
      action: "Deactivated",
      changes: [{ field: "Status", oldValue: po.status, newValue: `Cancelled: ${reason.trim()}` }],
    });
  });
}

export interface InvoiceInput {
  vendorId: string;
  purchaseOrderId?: string;
  invoiceNumber: string;
  invoiceDate: string;
  /** Leave out to work it out from the vendor's payment terms. */
  dueDate?: string;
  amountCents: number;
  notes?: string;
}

/** Records a vendor's invoice (Part F step 5), with its PDF if given. */
export async function createInvoice(input: InvoiceInput, file?: File): Promise<Invoice> {
  await simulate();
  need("purchasing");
  const db0 = getState();
  const vendor = db0.contractors.find((c) => c.id === input.vendorId);
  if (!vendor) throw new DataError("Pick the vendor.");
  const num = input.invoiceNumber.trim();
  if (!num) throw new DataError("Enter their invoice number.");
  if (db0.invoices.some((i) => i.vendorId === input.vendorId && i.invoiceNumber.toLowerCase() === num.toLowerCase() && i.status !== "Void"))
    throw new DataError(`Invoice ${num} from ${vendor.name} is already recorded.`);
  if (!isIsoDate(input.invoiceDate)) throw new DataError("Enter the invoice date.");
  if (!(Number.isInteger(input.amountCents) && input.amountCents > 0)) throw new DataError("Enter the amount.");
  const po = input.purchaseOrderId ? db0.purchaseOrders.find((p) => p.id === input.purchaseOrderId) : undefined;
  if (input.purchaseOrderId && !po) throw new DataError("That PO no longer exists.");
  if (po && po.vendorId !== input.vendorId) throw new DataError(`${po.number} is with a different vendor.`);
  if (po?.status === "Cancelled") throw new DataError(`${po.number} is cancelled.`);
  const dueDate = input.dueDate || dueDateFromTerms(input.invoiceDate, vendor.paymentTerms);
  if (dueDate < input.invoiceDate) throw new DataError("The due date can't be before the invoice date.");
  const at = now();
  let inv!: Invoice;
  update((db) => {
    inv = {
      id: newId("INV"),
      vendorId: input.vendorId,
      purchaseOrderId: po?.id,
      invoiceNumber: num,
      invoiceDate: input.invoiceDate,
      dueDate,
      amountCents: input.amountCents,
      status: "Received",
      notes: input.notes?.trim() || undefined,
      active: true,
      ...created(at, actorOf(db)),
    };
    let attachments = db.attachments;
    if (file) {
      const att: Attachment = {
        id: newId("ATT"),
        owner: { type: "Invoice", id: inv.id },
        fileName: file.name,
        size: file.size,
        mimeType: file.type || undefined,
        kind: "Invoice",
        active: true,
        ...created(at, actorOf(db)),
      };
      putFile(att.id, file);
      attachments = [...attachments, att];
    }
    return withAudit({ ...db, invoices: [...db.invoices, inv], attachments }, at, {
      entityType: "Invoice",
      entityId: inv.id,
      entityName: `${num} from ${vendor.name}`,
      action: "Created",
      changes: [
        { field: "Amount", oldValue: "—", newValue: money(inv.amountCents) },
        { field: "Invoice date", oldValue: "—", newValue: inv.invoiceDate },
        { field: "Due", oldValue: "—", newValue: `${dueDate}${input.dueDate ? "" : ` (${vendor.paymentTerms})`}` },
        ...(po ? [{ field: "PO", oldValue: "—", newValue: po.number }] : []),
        ...(file ? [{ field: "File", oldValue: "—", newValue: file.name }] : []),
      ],
    });
  });
  return inv;
}

export interface InvoiceStatusInput {
  /** Paid: the date it was paid and a reference (check number…). */
  paidDate?: string;
  paymentRef?: string;
  /** Disputed, resolving a dispute, or void: what's wrong / why. */
  note?: string;
}

/** Moves an invoice along: Received → Approved → Paid, or Disputed, or Void (Part F step 7). */
export async function setInvoiceStatus(id: string, to: InvoiceStatus, input: InvoiceStatusInput = {}): Promise<void> {
  await simulate();
  need("purchasing");
  const at = now();
  update((db) => {
    const inv = db.invoices.find((i) => i.id === id);
    if (!inv) throw new DataError("That invoice no longer exists.");
    if (!INVOICE_NEXT[inv.status].includes(to)) throw new DataError(`A ${inv.status.toLowerCase()} invoice can't be marked ${to.toLowerCase()}.`);
    const note = input.note?.trim();
    if ((to === "Disputed" || to === "Void") && !note) throw new DataError(to === "Void" ? "Say why it's void." : "Say what's wrong with it.");
    if (to === "Paid") {
      if (!input.paidDate || !isIsoDate(input.paidDate)) throw new DataError("Enter the date it was paid.");
      if (input.paidDate < inv.invoiceDate) throw new DataError("It can't be paid before the invoice date.");
    }
    const after: Invoice = bumped(
      {
        ...inv,
        status: to,
        ...(to === "Approved" ? { approvedBy: actorOf(db), approvedAt: at } : {}),
        ...(to === "Paid" ? { paidDate: input.paidDate, paymentRef: input.paymentRef?.trim() || undefined } : {}),
        ...(to === "Disputed" ? { disputeNote: note } : {}),
        ...(to === "Received" && inv.status === "Disputed" ? { disputeNote: undefined } : {}),
        ...(to === "Void" ? { voidReason: note, active: false } : {}),
      },
      at,
      actorOf(db)
    );
    const vendor = db.contractors.find((c) => c.id === inv.vendorId)?.name ?? "";
    const detail =
      to === "Paid"
        ? `Paid ${input.paidDate}${after.paymentRef ? ` · ${after.paymentRef}` : ""}`
        : to === "Received" && inv.status === "Disputed"
          ? `Received (dispute resolved${note ? `: ${note}` : ""})`
          : note
            ? `${to}: ${note}`
            : to;
    return withAudit({ ...db, invoices: db.invoices.map((i) => (i.id === id ? after : i)) }, at, {
      entityType: "Invoice",
      entityId: id,
      entityName: `${inv.invoiceNumber} from ${vendor}`,
      action: to === "Void" ? "Deactivated" : "Updated",
      changes: [{ field: "Status", oldValue: inv.status, newValue: detail }],
    });
  });
}

/** Corrects an invoice's details while it's still Received or Disputed. */
export async function updateInvoice(id: string, patch: Partial<Pick<Invoice, "invoiceNumber" | "invoiceDate" | "dueDate" | "amountCents" | "purchaseOrderId" | "notes">>): Promise<void> {
  await simulate();
  need("purchasing");
  const at = now();
  update((db) => {
    const inv = db.invoices.find((i) => i.id === id);
    if (!inv) throw new DataError("That invoice no longer exists.");
    if (inv.status !== "Received" && inv.status !== "Disputed") throw new DataError(`A ${inv.status.toLowerCase()} invoice can't be edited.`);
    const after = bumped({ ...inv, ...patch }, at, actorOf(db));
    if (!after.invoiceNumber.trim()) throw new DataError("Enter their invoice number.");
    if (!(Number.isInteger(after.amountCents) && after.amountCents > 0)) throw new DataError("Enter the amount.");
    if (after.dueDate < after.invoiceDate) throw new DataError("The due date can't be before the invoice date.");
    const po = after.purchaseOrderId ? db.purchaseOrders.find((p) => p.id === after.purchaseOrderId) : undefined;
    if (po && po.vendorId !== inv.vendorId) throw new DataError(`${po.number} is with a different vendor.`);
    const show = (k: string, v: unknown) => (k === "amountCents" ? money(v as number) : k === "purchaseOrderId" ? db.purchaseOrders.find((p) => p.id === v)?.number ?? "—" : String(v ?? "—"));
    const labels: Record<string, string> = { invoiceNumber: "Invoice number", invoiceDate: "Invoice date", dueDate: "Due", amountCents: "Amount", purchaseOrderId: "PO", notes: "Notes" };
    const changes = (Object.keys(patch) as (keyof typeof patch)[])
      .filter((k) => (inv[k] ?? "") !== (after[k] ?? ""))
      .map((k) => ({ field: labels[k], oldValue: show(k, inv[k]), newValue: show(k, after[k]) }));
    if (!changes.length) return db;
    return withAudit({ ...db, invoices: db.invoices.map((i) => (i.id === id ? after : i)) }, at, {
      entityType: "Invoice",
      entityId: id,
      entityName: `${inv.invoiceNumber} from ${db.contractors.find((c) => c.id === inv.vendorId)?.name ?? ""}`,
      action: "Updated",
      changes,
    });
  });
}

/**
 * Replace a broken asset (Part F step 9): retires it with the reason and raises a PO for the new
 * one. When that line is received, "Create asset from this line" makes the replacement.
 */
export async function replaceAsset(
  assetId: string,
  input: { reason: string; vendorId: string; orderDate: string; description: string; unitPriceCents: number }
): Promise<PurchaseOrder> {
  await simulate();
  need("assets.edit");
  const db0 = getState();
  const old = db0.assets.find((a) => a.id === assetId);
  if (!old) throw new DataError("Asset not found.");
  needAsset(db0, old);
  if (old.lifecycle !== "Active") throw new DataError(`${assetId} is already ${old.lifecycle.toLowerCase()}.`);
  if (old.custody === "At contractor") throw new DataError(`${assetId} is out at a contractor. Check it back in first.`);
  if (!input.reason.trim()) throw new DataError("Say why it's being replaced.");
  if (!db0.contractors.some((c) => c.id === input.vendorId && c.active)) throw new DataError("Pick an active vendor.");
  const lines: PoLineInput[] = [{ kind: "Purchase", description: input.description, qty: 1, unitPriceCents: input.unitPriceCents, replacesAssetId: assetId }];
  checkPoLines(db0, lines);
  const at = now();
  let po!: PurchaseOrder;
  update((db) => {
    const before = db.assets.find((a) => a.id === assetId)!;
    const after = bumped({ ...before, lifecycle: "Retired" as const, lifecycleReason: `Replaced: ${input.reason.trim()}` }, at, actorOf(db));
    let next: DbState = { ...db, assets: db.assets.map((a) => (a.id === assetId ? after : a)) };
    next = withAudit(next, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: assetLabel(after),
      action: "Deactivated",
      changes: [{ field: "Lifecycle", oldValue: before.lifecycle, newValue: `Retired: replaced (${input.reason.trim()})` }],
    });
    next = dropFromWorkOrders(next, assetId, "Retired (replaced)", at);
    po = newPo(next, { vendorId: input.vendorId, orderDate: input.orderDate, lines }, at);
    return poCreatedAudit({ ...next, purchaseOrders: [...next.purchaseOrders, po] }, po, at, [{ field: "Replaces", oldValue: "—", newValue: assetId }]);
  });
  return po;
}

/**
 * After "Create asset from this line": ties the new asset to the PO line it was bought on, and
 * when the line replaces an old asset, links old ↔ new so each one's history shows the other.
 */
export async function linkAssetToPoLine(poId: string, lineId: string, newAssetId: string): Promise<void> {
  await simulate();
  need("purchasing", "assets.edit");
  const at = now();
  update((db) => {
    const po = db.purchaseOrders.find((p) => p.id === poId);
    const line = po?.lines.find((l) => l.id === lineId);
    if (!po || !line) throw new DataError("That PO line no longer exists.");
    const made = line.createdAssetIds ?? [];
    if (made.length >= line.receivedQty) throw new DataError(made.length ? "An asset has already been made for each unit received on this line." : "Receive the line first.");
    const lines = po.lines.map((l) => (l.id === lineId ? { ...l, createdAssetIds: [...made, newAssetId] } : l));
    let next: DbState = { ...db, purchaseOrders: db.purchaseOrders.map((p) => (p.id === poId ? bumped({ ...p, lines }, at, actorOf(db)) : p)) };
    next = withAudit(next, at, {
      entityType: "Purchase Order",
      entityId: po.id,
      entityName: po.number,
      action: "Updated",
      changes: [{ field: `Asset made from "${line.description}"`, oldValue: "—", newValue: newAssetId }],
    });
    if (line.replacesAssetId) {
      const oldId = line.replacesAssetId;
      next = {
        ...next,
        assets: next.assets.map((a) =>
          a.id === oldId ? bumped({ ...a, replacedByAssetId: newAssetId }, at, actorOf(db)) : a.id === newAssetId ? bumped({ ...a, replacesAssetId: oldId }, at, actorOf(db)) : a
        ),
      };
      const oldA = next.assets.find((a) => a.id === oldId)!;
      const newA = next.assets.find((a) => a.id === newAssetId)!;
      next = withAudit(next, at, { entityType: "Asset", entityId: oldId, entityName: assetLabel(oldA), action: "Updated", changes: [{ field: "Replaced by", oldValue: "—", newValue: newAssetId }] });
      next = withAudit(next, at, { entityType: "Asset", entityId: newAssetId, entityName: assetLabel(newA), action: "Updated", changes: [{ field: "Replaces", oldValue: "—", newValue: oldId }] });
    }
    return next;
  });
}

// ---------------------------------------------------------------------------------------------
// Connections to other databases and their feeds (see utils/sync.ts and data/sync.ts)
// ---------------------------------------------------------------------------------------------

export type ConnectionDraft = Omit<ExternalConnection, "id" | "active" | MetaKeys>;

const CONNECTION_LABELS: Partial<Record<keyof ExternalConnection, string>> = {
  name: "Name",
  kind: "Database type",
  preset: "Suggest columns from",
  host: "Server",
  port: "Port",
  instance: "Instance",
  database: "Database",
  user: "User",
  file: "File",
  encrypt: "Encrypted",
  trustCert: "Trust the server's certificate",
  note: "Note",
};

function labelledChanges<T>(labels: Partial<Record<keyof T, string>>, before: Partial<T>, after: Partial<T>): AuditChange[] {
  const out: AuditChange[] = [];
  for (const k of Object.keys(labels) as (keyof T)[]) {
    const a = before[k];
    const b = after[k];
    if (JSON.stringify(a ?? null) === JSON.stringify(b ?? null)) continue;
    const show = (v: unknown) => (v === undefined || v === null || v === "" ? "—" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v));
    out.push({ field: labels[k]!, oldValue: show(a), newValue: show(b) });
  }
  return out;
}

/** Adds or edits a connection (never its password: that's kept outside the data). */
export async function saveConnection(draft: ConnectionDraft, id?: string): Promise<ExternalConnection> {
  await simulate();
  need("connections");
  const name = draft.name.trim();
  if (!name) throw new DataError("Give the connection a name.");
  const fileKind = draft.kind === "sqlite" || draft.kind === "spreadsheet";
  if (fileKind ? !draft.file?.trim() : !draft.host?.trim()) throw new DataError(fileKind ? "Pick the file." : "Enter the server name.");
  if (draft.kind === "spreadsheet" && !/\.(csv|tsv|txt|xlsx|xlsm|xls|xlsb|ods)$/i.test(draft.file!.trim())) throw new DataError("Use a .xlsx, .xls, .ods or .csv file.");
  const at = now();
  let saved!: ExternalConnection;
  update((db) => {
    const before = id ? db.connections.find((c) => c.id === id) : undefined;
    if (id && !before) throw new DataError("That connection is gone.");
    if (db.connections.some((c) => c.id !== id && c.active && c.name.toLowerCase() === name.toLowerCase())) throw new DataError(`There's already a connection called ${name}.`);
    saved = before
      ? bumped({ ...before, ...draft, name }, at, actorOf(db))
      : { ...draft, name, id: nextSequentialId("CON-", db.connections.map((c) => c.id)), active: true, ...created(at, actorOf(db)) };
    const changes = labelledChanges<ExternalConnection>(CONNECTION_LABELS, before ?? {}, saved);
    const next = { ...db, connections: before ? db.connections.map((c) => (c.id === id ? saved : c)) : [...db.connections, saved] };
    return changes.length || !before ? withAudit(next, at, { entityType: "Connection", entityId: saved.id, entityName: name, action: before ? "Updated" : "Created", changes }) : next;
  });
  return saved;
}

export async function setConnectionActive(id: string, active: boolean): Promise<void> {
  await simulate();
  need("connections");
  const at = now();
  update((db) => {
    const c = db.connections.find((x) => x.id === id);
    if (!c || c.active === active) return db;
    const next = {
      ...db,
      connections: db.connections.map((x) => (x.id === id ? bumped({ ...x, active }, at, actorOf(db)) : x)),
      // Its feeds stop with it.
      syncFeeds: active ? db.syncFeeds : db.syncFeeds.map((f) => (f.connectionId === id && f.active ? bumped({ ...f, active: false }, at, actorOf(db)) : f)),
    };
    return withAudit(next, at, { entityType: "Connection", entityId: id, entityName: c.name, action: active ? "Reactivated" : "Deactivated", changes: [] });
  });
}

export type SyncFeedDraft = Omit<SyncFeed, "id" | "active" | "lastRunAt" | "lastRunSummary" | MetaKeys>;

const FEED_LABELS: Partial<Record<keyof SyncFeed, string>> = {
  name: "Name",
  entity: "Moves",
  direction: "Direction",
  schema: "Schema",
  table: "Table",
  query: "Query",
  keyColumn: "Their key column",
  keyField: "Our key field",
  mappings: "Columns",
  addNew: "Add new assets here",
  addThere: "Add new rows there",
  conflict: "When both changed",
  createMissingLists: "Create missing list entries",
  defaults: "Defaults for new assets",
  statusMap: "Status words",
};

export async function saveSyncFeed(draft: SyncFeedDraft, id?: string): Promise<SyncFeed> {
  await simulate();
  need("connections");
  const name = draft.name.trim();
  if (!name) throw new DataError("Give the feed a name.");
  if (!draft.table?.trim() && !draft.query?.trim()) throw new DataError("Pick their table (or write a query).");
  if (draft.query?.trim() && draft.direction !== "in") throw new DataError("A feed that reads a query can only bring data in: pick a table to send data out.");
  if (!draft.keyColumn || !draft.keyField) throw new DataError("Pick the column and field that identify the same item on both sides.");
  if (draft.entity === "records" && draft.direction !== "out") throw new DataError("Calibration results can only be sent out.");
  const cols = new Set<string>();
  for (const m of draft.mappings) {
    const k = m.column.toLowerCase();
    if (cols.has(k) || k === draft.keyColumn.toLowerCase()) throw new DataError(`Their column ${m.column} is used twice.`);
    cols.add(k);
  }
  if (draft.direction !== "out" && draft.entity === "assets" && draft.addNew && !draft.defaults.typeId && !draft.mappings.some((m) => m.field === "typeId"))
    throw new DataError("New assets need a type: map their type column, or pick a default type.");
  const at = now();
  let saved!: SyncFeed;
  update((db) => {
    if (!db.connections.some((c) => c.id === draft.connectionId)) throw new DataError("Pick a connection.");
    const before = id ? db.syncFeeds.find((f) => f.id === id) : undefined;
    if (id && !before) throw new DataError("That feed is gone.");
    saved = before
      ? bumped({ ...before, ...draft, name }, at, actorOf(db))
      : { ...draft, name, id: nextSequentialId("FEED-", db.syncFeeds.map((f) => f.id)), active: true, ...created(at, actorOf(db)) };
    const raw = labelledChanges<SyncFeed>(FEED_LABELS, before ?? {}, saved);
    // Long values (column lists) say what kind of change, not the whole JSON.
    const changes = raw.map((c) => (c.newValue.startsWith("[") || c.newValue.startsWith("{") ? { ...c, oldValue: before ? "(earlier)" : "—", newValue: "(changed)" } : c));
    // Changing which columns or key are used makes the last run's memory meaningless.
    const reset = before && (before.keyColumn !== saved.keyColumn || before.keyField !== saved.keyField || before.connectionId !== saved.connectionId || before.table !== saved.table);
    const next = {
      ...db,
      syncFeeds: before ? db.syncFeeds.map((f) => (f.id === id ? saved : f)) : [...db.syncFeeds, saved],
      syncLinks: reset ? db.syncLinks.filter((l) => l.feedId !== saved.id) : db.syncLinks,
    };
    return changes.length || !before ? withAudit(next, at, { entityType: "Sync Feed", entityId: saved.id, entityName: name, action: before ? "Updated" : "Created", changes }) : next;
  });
  return saved;
}

export async function setSyncFeedActive(id: string, active: boolean): Promise<void> {
  await simulate();
  need("connections");
  const at = now();
  update((db) => {
    const f = db.syncFeeds.find((x) => x.id === id);
    if (!f || f.active === active) return db;
    const next = { ...db, syncFeeds: db.syncFeeds.map((x) => (x.id === id ? bumped({ ...x, active }, at, actorOf(db)) : x)) };
    return withAudit(next, at, { entityType: "Sync Feed", entityId: id, entityName: f.name, action: active ? "Reactivated" : "Deactivated", changes: [] });
  });
}

/** One of our assets to add or change from their data (lookups already turned into our IDs). */
export interface SyncAssetChange {
  kind: "create" | "update";
  /** Update: our asset. Create: the new ID (their key when matched on Asset ID). */
  assetId: string;
  patch: Partial<CalibrationAsset>;
}

/** One of our people, departments, locations or calendar events to add or change from their data. */
export interface SyncListChange {
  kind: "create" | "update";
  /** Update: ours. */
  id?: string;
  /** Our fields (lookups already turned into our IDs); a location's is its whole path. */
  patch: Record<string, unknown>;
}

const LIST_ENTITY: Record<"people" | "departments" | "locations" | "events", { key: "people" | "departments" | "locations" | "calendarEvents"; audit: EntityType; prefix: string }> = {
  people: { key: "people", audit: "Person", prefix: "PER-" },
  departments: { key: "departments", audit: "Department", prefix: "DEP-" },
  locations: { key: "locations", audit: "Location", prefix: "LOC-" },
  events: { key: "calendarEvents", audit: "Calendar Event", prefix: "EVT-" },
};

/** Applies list changes from a feed inside an update. */
function applyListChanges(db0: DbState, entity: keyof typeof LIST_ENTITY, changes: SyncListChange[], at: string, source: AuditChange): [DbState, number, number] {
  const spec = LIST_ENTITY[entity];
  let db = db0;
  let createdN = 0;
  let updatedN = 0;
  const show = (v: unknown) => (v === undefined || v === null || v === "" ? "—" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v));
  for (const ch of changes) {
    const p = { ...ch.patch };
    if (entity === "locations") {
      // The path is the key; only "in use" can change on an existing one.
      let id = ch.id;
      if (ch.kind === "create") {
        const [next, leaf, added] = ensureLocationPathIn(db, String(p.path ?? ""), at);
        if (!leaf) continue;
        db = next;
        id = leaf;
        if (added.length) createdN++;
      }
      const before = db.locations.find((l) => l.id === id);
      if (!before) continue;
      if (p.active !== undefined && p.active !== before.active) {
        db = { ...db, locations: db.locations.map((l) => (l.id === id ? bumped({ ...l, active: p.active as boolean }, at, actorOf(db)) : l)) };
        if (ch.kind === "update") updatedN++;
      }
      db = withAudit(db, at, { entityType: "Location", entityId: id!, entityName: locationLabel(db.locations, id), action: ch.kind === "create" ? "Imported" : "Updated", changes: [{ field: "In use", oldValue: show(before.active), newValue: show(p.active ?? before.active) }, source] });
      continue;
    }
    delete p.path;
    if (entity === "events") {
      if (p.start !== undefined && !isIsoDate(String(p.start))) throw new DataError(`"${p.title ?? ch.id}": the start date isn't a date.`);
      if (p.end && !isIsoDate(String(p.end))) delete p.end;
    }
    const list = db[spec.key] as unknown as ({ id: string } & Meta & Record<string, unknown>)[];
    if (ch.kind === "update") {
      const before = list.find((x) => x.id === ch.id);
      if (!before) continue;
      const after = bumped({ ...before, ...p }, at, actorOf(db)) as typeof before;
      const diff = Object.keys(p)
        .filter((k) => before[k] !== after[k])
        .map((k) => ({ field: k, oldValue: show(before[k]), newValue: show(after[k]) }));
      if (!diff.length) continue;
      db = { ...db, [spec.key]: list.map((x) => (x.id === before.id ? after : x)) };
      db = withAudit(db, at, { entityType: spec.audit, entityId: before.id, entityName: String(after.name ?? after.title ?? before.id), action: "Updated", changes: [...diff, source] });
      updatedN++;
    } else {
      const name = String((entity === "events" ? p.title : p.name) ?? "").trim();
      if (!name) throw new DataError(entity === "events" ? "An event has no title." : `A new ${entity === "people" ? "person" : "department"} has no name.`);
      if (entity === "events" && !p.start) throw new DataError(`"${name}" has no start date.`);
      if (entity !== "events" && list.some((x) => String(x.name).toLowerCase() === name.toLowerCase())) continue;
      const id = nextSequentialId(spec.prefix, list.map((x) => x.id), 1);
      const item = { id, active: true, ...(entity === "events" ? { closed: false } : {}), ...p, ...created(at, actorOf(db)) };
      db = { ...db, [spec.key]: [...list, item] };
      db = withAudit(db, at, {
        entityType: spec.audit,
        entityId: id,
        entityName: name,
        action: "Imported",
        changes: [...Object.keys(p).map((k) => ({ field: k, oldValue: "—", newValue: show(p[k]) })), source],
      });
      createdN++;
    }
  }
  return [db, createdN, updatedN];
}

/**
 * Applies a run of a feed here, all at once: the asset changes (each audited, with where it came
 * from), the run's memory of both sides (sync links) and the feed's last-run line.
 */
export async function applySyncRun(input: {
  feedId: string;
  changes: SyncAssetChange[];
  /** For feeds of people, departments, locations or calendar events. */
  listChanges?: SyncListChange[];
  links: SyncLink[];
  summary: string;
}): Promise<{ created: number; updated: number }> {
  await simulate();
  need("connections");
  const at = now();
  let createdN = 0;
  let updatedN = 0;
  update((db0) => {
    const feed = db0.syncFeeds.find((f) => f.id === input.feedId);
    if (!feed) throw new DataError("That feed is gone.");
    const conn = db0.connections.find((c) => c.id === feed.connectionId);
    const source: AuditChange = { field: "From", oldValue: "—", newValue: `${conn?.name ?? "another database"} (${feed.name})` };
    let db = db0;
    const assets = new Map(db.assets.map((a) => [a.id, a]));
    const added: CalibrationAsset[] = [];
    for (const ch of input.changes) {
      if (ch.kind === "update") {
        const before = assets.get(ch.assetId);
        if (!before) throw new DataError(`${ch.assetId} isn't here any more.`);
        let after = bumped({ ...before, ...ch.patch } as CalibrationAsset, at, actorOf(db));
        if (after.lifecycle === "In Storage" && !after.storageLocationId) after = { ...after, storageLocationId: after.locationId };
        // A new interval or last date without a due date from them: work the due date out.
        if (ch.patch.dueDate === undefined && (ch.patch.intervalMonths !== undefined || ch.patch.lastCal !== undefined) && after.lastCal)
          after = { ...after, dueDate: nextDueDate(after.lastCal, after.intervalMonths, effectiveDueDateStyle(db, after)) };
        const changes = diffAsset(db, before, after);
        if (ch.patch.lastCal !== undefined && ch.patch.lastCal !== before.lastCal) changes.push({ field: "Last calibration", oldValue: before.lastCal || "—", newValue: after.lastCal || "—" });
        if (!changes.length) continue;
        assets.set(after.id, after);
        db = withAudit(db, at, { entityType: "Asset", entityId: after.id, entityName: assetLabel(after), action: "Updated", changes: [...changes, source] });
        updatedN++;
      } else {
        const id = ch.assetId.trim();
        if (!id) throw new DataError("A new asset has no ID.");
        if (assets.has(id) || added.some((a) => a.id.toLowerCase() === id.toLowerCase()) || db.assets.some((a) => a.id.toLowerCase() === id.toLowerCase()))
          throw new DataError(`Asset ID ${id} is already in use.`);
        const p = ch.patch;
        let asset: CalibrationAsset = {
          id,
          uuid: crypto.randomUUID(),
          name: "",
          manufacturer: "",
          model: "",
          serial: "",
          typeId: feed.defaults.typeId ?? "",
          subtypeId: feed.defaults.subtypeId ?? "",
          lifecycle: "Active",
          calRequirement: "Calibration required",
          isStandard: false,
          calibrationProvider: feed.defaults.calibrationProvider ?? "Internal",
          custody: "In house",
          accreditationsRequired: [],
          intervalMonths: feed.defaults.intervalMonths ?? 12,
          lastCal: "",
          dueDate: "",
          ...p,
          ...created(at, actorOf(db)),
        } as CalibrationAsset;
        if (!asset.typeId) throw new DataError(`${id}: no type (map their type column or pick a default type).`);
        if (!asset.dueDate) asset = { ...asset, dueDate: asset.lastCal ? nextDueDate(asset.lastCal, asset.intervalMonths, effectiveDueDateStyle(db, asset)) : todayLocal() };
        if (asset.lifecycle === "In Storage" && !asset.storageLocationId) asset = { ...asset, storageLocationId: asset.locationId };
        added.push(asset);
        const blank = Object.fromEntries(Object.keys(ASSET_FIELD_LABELS).map((k) => [k, undefined])) as unknown as CalibrationAsset;
        db = withAudit(db, at, { entityType: "Asset", entityId: id, entityName: assetLabel(asset), action: "Imported", changes: [...diffAsset(db, { ...asset, ...blank }, asset), source] });
        createdN++;
      }
    }
    if (input.listChanges?.length && feed.entity !== "assets" && feed.entity !== "records") {
      const [next, c, u] = applyListChanges(db, feed.entity, input.listChanges, at, source);
      db = next;
      createdN += c;
      updatedN += u;
    }
    const linkIds = new Set(input.links.map((l) => l.id));
    return {
      ...db,
      assets: [...added, ...db.assets.map((a) => assets.get(a.id) ?? a)],
      syncLinks: [...db.syncLinks.filter((l) => !linkIds.has(l.id)), ...input.links],
      syncFeeds: db.syncFeeds.map((f) => (f.id === feed.id ? { ...f, lastRunAt: at, lastRunSummary: input.summary } : f)),
    };
  });
  return { created: createdN, updated: updatedN };
}

// ---------------------------------------------------------------------------------------------
// The local API: its settings and keys
// ---------------------------------------------------------------------------------------------

/** Turns the local API on or off and sets its port (Connections permission, not Settings). */
export async function saveApiSettings(patch: Pick<Partial<AppSettings>, "apiEnabled" | "apiPort" | "apiLan">): Promise<AppSettings> {
  await simulate();
  need("connections");
  if (patch.apiPort !== undefined && !(Number.isInteger(patch.apiPort) && patch.apiPort >= 1024 && patch.apiPort <= 65535)) throw new DataError("Use a port from 1024 to 65535.");
  return asInner(() => saveSettings(patch));
}

/**
 * Makes a key for another program. It acts as `userId`, with that user's role: you can make keys
 * for yourself, and for others only with the Users and roles permission. Returns the key, which is
 * shown once and never kept (only its hash is, on the Rust side).
 */
export async function createApiKey(name: string, userId: string, makeSecret: (keyId: string) => Promise<string>): Promise<{ key: string; record: ApiKey }> {
  await simulate();
  need("connections");
  const db0 = getState();
  if (userId !== actorOf(db0)) need("users");
  const clean = name.trim();
  if (!clean) throw new DataError("Say what the key is for (e.g. the program using it).");
  const user = db0.users.find((u) => u.id === userId && u.active);
  if (!user) throw new DataError("Pick an active user for the key to act as.");
  const id = nextSequentialId("KEY-", db0.apiKeys.map((k) => k.id), 1);
  const key = await makeSecret(id);
  const at = now();
  const record: ApiKey = { id, name: clean, userId, prefix: key.slice(0, 8), active: true, ...created(at, actorOf(db0)) };
  update((db) =>
    withAudit({ ...db, apiKeys: [...db.apiKeys, record] }, at, {
      entityType: "API Key",
      entityId: id,
      entityName: clean,
      action: "Created",
      changes: [
        { field: "Acts as", oldValue: "—", newValue: `${user.name} (${roleOf(db, userId).name})` },
        { field: "Key starts", oldValue: "—", newValue: `${record.prefix}…` },
      ],
    })
  );
  return { key, record };
}

/** Stops a key working, for good. */
export async function revokeApiKey(id: string, forget: (keyId: string) => Promise<void>): Promise<void> {
  await simulate();
  need("connections");
  const k = getState().apiKeys.find((x) => x.id === id);
  if (!k) throw new DataError("That key is gone.");
  if (k.userId !== actorOf(getState())) need("users");
  await forget(id);
  if (!k.active) return;
  const at = now();
  update((db) =>
    withAudit({ ...db, apiKeys: db.apiKeys.map((x) => (x.id === id ? bumped({ ...x, active: false }, at, actorOf(db)) : x)) }, at, {
      entityType: "API Key",
      entityId: id,
      entityName: k.name,
      action: "Deactivated",
      changes: [{ field: "Status", oldValue: "Active", newValue: "Revoked" }],
    })
  );
}

/** Notes when a key was last used (at most once an hour, and not logged). */
export function touchApiKey(id: string): void {
  const k = getState().apiKeys.find((x) => x.id === id);
  if (!k) return;
  const at = now();
  if (k.lastUsedAt && at.slice(0, 13) === k.lastUsedAt.slice(0, 13)) return;
  update((db) => ({ ...db, apiKeys: db.apiKeys.map((x) => (x.id === id ? { ...x, lastUsedAt: at } : x)) }));
}

// ---------------------------------------------------------------------------------------------
// Check out / check in, and the use log (repairs, damage, inspections…)
// ---------------------------------------------------------------------------------------------

/** The open loan for an asset, if it's checked out. */
export function openLoan(db: Pick<DbState, "checkOuts">, assetId: string): CheckOut | undefined {
  return db.checkOuts.find((c) => c.assetId === assetId && !c.returnedAt);
}

/**
 * Lends a gauge to someone until `expectedReturn`. It must be active, here (not at a contractor or
 * already out), and usable: an overdue or failed gauge isn't handed out.
 */
export async function checkOutAsset(assetId: string, v: { personId: string; expectedReturn?: string; note?: string }): Promise<CheckOut> {
  await simulate();
  need("loans");
  const db0 = getState();
  const asset = db0.assets.find((a) => a.id === assetId);
  if (!asset) throw new DataError(`Asset ${assetId} not found.`);
  needAsset(db0, asset);
  if (asset.lifecycle !== "Active") throw new DataError(`${assetId} is ${asset.lifecycle.toLowerCase()}: make it active first.`);
  if (asset.custody === "At contractor") throw new DataError(`${assetId} is at a contractor.`);
  if (asset.custody === "Checked out" || openLoan(db0, assetId)) throw new DataError(`${assetId} is already checked out.`);
  const status = buildAssetView(db0, asset, todayLocal()).status;
  if (status === "Overdue" || status === "Out of Tolerance" || status === "Needs Review")
    throw new DataError(`${assetId} is ${status.toLowerCase()}, so it can't be handed out. Calibrate or review it first.`);
  const person = db0.people.find((p) => p.id === v.personId && p.active);
  if (!person) throw new DataError("Pick who's taking it.");
  const today = todayLocal();
  if (v.expectedReturn && !isIsoDate(v.expectedReturn)) throw new DataError("Enter the return date as a date.");
  if (v.expectedReturn && v.expectedReturn < today) throw new DataError("The return date can't be in the past.");
  const at = now();
  let loan!: CheckOut;
  update((db) => {
    loan = {
      id: nextSequentialId("OUT-", db.checkOuts.map((c) => c.id), 1),
      assetId,
      personId: person.id,
      outAt: at,
      expectedReturn: v.expectedReturn || undefined,
      note: v.note?.trim() || undefined,
      ...created(at, actorOf(db)),
    };
    const a = db.assets.find((x) => x.id === assetId)!;
    const next = { ...db, checkOuts: [...db.checkOuts, loan], assets: db.assets.map((x) => (x.id === assetId ? bumped({ ...a, custody: "Checked out" as const }, at, actorOf(db)) : x)) };
    return withAudit(next, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: a.name,
      action: "Checked out",
      changes: [
        { field: "Checked out to", oldValue: "—", newValue: person.name },
        { field: "Due back", oldValue: "—", newValue: loan.expectedReturn ?? "—" },
        ...(loan.note ? [{ field: "Note", oldValue: "—", newValue: loan.note }] : []),
      ],
    });
  });
  return loan;
}

/** Takes a gauge back. If it came back damaged, a Damage entry goes in its use log. */
export async function checkInAsset(assetId: string, v: { damaged?: boolean; note?: string } = {}): Promise<void> {
  await simulate();
  need("loans");
  const db0 = getState();
  const asset = db0.assets.find((a) => a.id === assetId);
  if (!asset) throw new DataError(`Asset ${assetId} not found.`);
  needAsset(db0, asset);
  const loan = openLoan(db0, assetId);
  if (!loan && asset.custody !== "Checked out") throw new DataError(`${assetId} isn't checked out.`);
  const note = v.note?.trim() || undefined;
  if (v.damaged && !note) throw new DataError("Say what's damaged.");
  const at = now();
  update((db) => {
    const who = db.people.find((p) => p.id === loan?.personId)?.name ?? "—";
    const a = db.assets.find((x) => x.id === assetId)!;
    let next: DbState = {
      ...db,
      checkOuts: db.checkOuts.map((c) => (c.id === loan?.id ? bumped({ ...c, returnedAt: at, returnedBy: actorOf(db), returnNote: note, returnedDamaged: v.damaged || undefined }, at, actorOf(db)) : c)),
      assets: db.assets.map((x) => (x.id === assetId ? bumped({ ...a, custody: "In house" as const }, at, actorOf(db)) : x)),
    };
    if (v.damaged) {
      const ev: AssetEvent = {
        id: nextSequentialId("EVT-", db.assetEvents.map((e) => e.id), 1),
        assetId,
        kind: "Damage",
        date: at.slice(0, 10),
        description: `Came back damaged from ${who}: ${note}`,
        active: true,
        ...created(at, actorOf(db)),
      };
      next = { ...next, assetEvents: [...next.assetEvents, ev] };
    }
    const late = loan?.expectedReturn && loan.expectedReturn < at.slice(0, 10);
    return withAudit(next, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: a.name,
      action: "Checked in",
      changes: [
        { field: "Back from", oldValue: who, newValue: late ? `In house (late; was due ${loan!.expectedReturn})` : "In house" },
        ...(v.damaged ? [{ field: "Condition", oldValue: "—", newValue: "Damaged" }] : []),
        ...(note ? [{ field: "Note", oldValue: "—", newValue: note }] : []),
      ],
    });
  });
}

export const ASSET_EVENT_KINDS: AssetEventKind[] = ["Repair", "Adjustment", "Damage", "Inspection", "Other"];

/** Logs something that happened to an asset outside a calibration: a repair, damage, an inspection… */
export async function addAssetEvent(assetId: string, v: { kind: AssetEventKind; date: string; description: string; costCents?: number }): Promise<AssetEvent> {
  await simulate();
  need("assets.edit", "calibrate", "loans");
  const db0 = getState();
  const asset = db0.assets.find((a) => a.id === assetId);
  if (!asset) throw new DataError(`Asset ${assetId} not found.`);
  needAsset(db0, asset);
  if (!ASSET_EVENT_KINDS.includes(v.kind)) throw new DataError("Pick what happened.");
  if (!isIsoDate(v.date)) throw new DataError("Enter the date.");
  if (v.date > todayLocal()) throw new DataError("The date can't be in the future.");
  const description = v.description.trim();
  if (!description) throw new DataError("Say what happened.");
  if (v.costCents !== undefined && !(Number.isInteger(v.costCents) && v.costCents >= 0)) throw new DataError("The cost must be a positive amount.");
  const at = now();
  let ev!: AssetEvent;
  update((db) => {
    ev = { id: nextSequentialId("EVT-", db.assetEvents.map((e) => e.id), 1), assetId, kind: v.kind, date: v.date, description, costCents: v.costCents || undefined, active: true, ...created(at, actorOf(db)) };
    return withAudit({ ...db, assetEvents: [...db.assetEvents, ev] }, at, {
      entityType: "Asset",
      entityId: assetId,
      entityName: asset.name,
      action: "Updated",
      changes: [{ field: `${v.kind} logged`, oldValue: "—", newValue: `${v.date}: ${description}${v.costCents ? ` (${formatMoney(v.costCents, db.settings.currencySymbol)})` : ""}` }],
    });
  });
  return ev;
}

/** Takes an entry out of the use log (kept, marked removed), with a reason. */
export async function removeAssetEvent(id: string, reason: string): Promise<void> {
  await simulate();
  need("assets.edit");
  const db0 = getState();
  const ev = db0.assetEvents.find((e) => e.id === id);
  if (!ev || !ev.active) throw new DataError("That entry is already gone.");
  needAsset(db0, db0.assets.find((a) => a.id === ev.assetId));
  if (!reason.trim()) throw new DataError("Say why it's being removed.");
  const at = now();
  update((db) =>
    withAudit({ ...db, assetEvents: db.assetEvents.map((e) => (e.id === id ? bumped({ ...e, active: false }, at, actorOf(db)) : e)) }, at, {
      entityType: "Asset",
      entityId: ev.assetId,
      entityName: db.assets.find((a) => a.id === ev.assetId)?.name ?? ev.assetId,
      action: "Updated",
      changes: [{ field: `${ev.kind} removed`, oldValue: `${ev.date}: ${ev.description}`, newValue: `Removed: ${reason.trim()}` }],
    })
  );
}

// ---------------------------------------------------------------------------------------------
// History retention (Settings › Data and backups): nothing is removed unless a period is set
// ---------------------------------------------------------------------------------------------

export interface PurgeResult {
  cutoff: string;
  counts: Record<string, number>;
  /** Stored files to remove from the database. */
  fileIds: string[];
}

/** The day before which history goes, for a retention period in years (undefined = keep forever). */
export function retentionCutoff(years: number, today = todayLocal()): string | undefined {
  if (!(years > 0)) return undefined;
  const [y, m, d] = today.split("-").map(Number);
  return `${String(y - years).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Removes history older than the retention period: retired, lost or inactive assets untouched since
 * then (with everything about them), and corrected or voided records, finished loans, removed files,
 * notes and use-log entries, discarded drafts and audit entries from before then. Nothing in use is
 * touched. One audit entry records what went. (The audit trail itself is trimmed on the Rust side.)
 */
export async function purgeHistory(opts: { automatic?: boolean } = {}): Promise<PurgeResult | null> {
  await simulate();
  if (!opts.automatic) need("settings");
  const db0 = getState();
  const cutoff = retentionCutoff(db0.settings.retentionYears);
  if (!cutoff) return null;
  const old = (t: string | undefined) => !!t && t.slice(0, 10) < cutoff;
  const goneAssets = new Set(db0.assets.filter((a) => a.lifecycle !== "Active" && old(a.updatedAt)).map((a) => a.id));
  const goneRecords = new Set(db0.records.filter((r) => goneAssets.has(r.assetId) || (!r.active && old(r.updatedAt))).map((r) => r.recordId));
  const ownerGone = (o: EntityRef) => (o.type === "Asset" && goneAssets.has(o.id)) || (o.type === "Calibration Record" && goneRecords.has(o.id));
  const goneFiles = db0.attachments.filter((a) => ownerGone(a.owner) || (!a.active && old(a.updatedAt)));
  const counts: Record<string, number> = {
    assets: goneAssets.size,
    records: goneRecords.size,
    drafts: db0.drafts.filter((d) => goneAssets.has(d.assetId) || (!d.active && old(d.updatedAt))).length,
    loans: db0.checkOuts.filter((c) => goneAssets.has(c.assetId) || (!!c.returnedAt && old(c.returnedAt))).length,
    events: db0.assetEvents.filter((e) => goneAssets.has(e.assetId) || (!e.active && old(e.updatedAt))).length,
    files: goneFiles.length,
    notes: db0.notes.filter((n) => ownerGone(n.owner) || (!n.active && old(n.updatedAt))).length,
    audit: db0.auditLog.filter((e) => old(e.timestamp)).length,
  };
  const at = now();
  const run = () =>
    update((db) => {
      const next: DbState = {
        ...db,
        assets: db.assets.filter((a) => !goneAssets.has(a.id)),
        records: db.records.filter((r) => !goneRecords.has(r.recordId)),
        drafts: db.drafts.filter((d) => !(goneAssets.has(d.assetId) || (!d.active && old(d.updatedAt)))),
        checkOuts: db.checkOuts.filter((c) => !(goneAssets.has(c.assetId) || (!!c.returnedAt && old(c.returnedAt)))),
        assetEvents: db.assetEvents.filter((e) => !(goneAssets.has(e.assetId) || (!e.active && old(e.updatedAt)))),
        intervalChanges: db.intervalChanges.filter((i) => !goneAssets.has(i.assetId)),
        attachments: db.attachments.filter((a) => !goneFiles.some((g) => g.id === a.id)),
        notes: db.notes.filter((n) => !(ownerGone(n.owner) || (!n.active && old(n.updatedAt)))),
        auditLog: db.auditLog.filter((e) => !old(e.timestamp)),
        settings: { ...db.settings, lastPurgeAt: at },
      };
      return withAudit(next, at, {
        entityType: "Settings",
        entityId: "retention",
        entityName: "History clean-up",
        action: "Updated",
        changes: [
          {
            field: `Removed history before ${cutoff}`,
            oldValue: "—",
            newValue:
              Object.entries(counts)
                .filter(([, n]) => n)
                .map(([k, n]) => `${n} ${k}`)
                .join(", ") || "nothing was old enough",
          },
        ],
      });
    });
  if (opts.automatic) await asInner(async () => run());
  else run();
  return { cutoff, counts, fileIds: goneFiles.map((f) => f.id) };
}

// ---------------------------------------------------------------------------------------------
// The plant calendar: shutdowns, holidays and events
// ---------------------------------------------------------------------------------------------

export type CalendarEventInput = Pick<CalendarEvent, "title" | "start" | "end" | "closed" | "note" | "externalId">;

function checkEvent(e: CalendarEventInput): CalendarEventInput {
  const title = e.title.trim();
  if (!title) throw new DataError("Give the event a title.");
  if (!isIsoDate(e.start)) throw new DataError("Pick the day it starts.");
  const end = e.end && isIsoDate(e.end) && e.end > e.start ? e.end : undefined;
  return { title, start: e.start, end, closed: !!e.closed, note: e.note?.trim() || undefined, externalId: e.externalId?.trim() || undefined };
}

/** Adds an event, or changes one when `id` is given. */
export async function saveCalendarEvent(input: CalendarEventInput, id?: string): Promise<string> {
  await simulate();
  need("settings", "workorders");
  const e = checkEvent(input);
  const at = now();
  let out = id ?? "";
  update((db) => {
    if (id) {
      const before = db.calendarEvents.find((x) => x.id === id);
      if (!before) throw new DataError("That event is gone.");
      const after = bumped({ ...before, ...e }, at, actorOf(db));
      const changes = (["title", "start", "end", "closed", "note"] as const)
        .filter((k) => before[k] !== after[k])
        .map((k) => ({ field: k[0].toUpperCase() + k.slice(1), oldValue: String(before[k] ?? "—"), newValue: String(after[k] ?? "—") }));
      if (!changes.length) return db;
      return withAudit({ ...db, calendarEvents: db.calendarEvents.map((x) => (x.id === id ? after : x)) }, at, { entityType: "Calendar Event", entityId: id, entityName: after.title, action: "Updated", changes });
    }
    out = nextSequentialId("EVT-", db.calendarEvents.map((x) => x.id), 1);
    const ev: CalendarEvent = { id: out, ...e, active: true, ...created(at, actorOf(db)) };
    return withAudit({ ...db, calendarEvents: [...db.calendarEvents, ev] }, at, {
      entityType: "Calendar Event",
      entityId: out,
      entityName: ev.title,
      action: "Created",
      changes: [{ field: "When", oldValue: "—", newValue: ev.end ? `${ev.start} – ${ev.end}` : ev.start }, ...(ev.closed ? [{ field: "Plant closed", oldValue: "—", newValue: "Yes" }] : [])],
    });
  });
  return out;
}

/** Takes an event off the calendar. It's kept (inactive) in the history. */
export async function removeCalendarEvent(id: string): Promise<void> {
  await simulate();
  need("settings", "workorders");
  const at = now();
  update((db) => {
    const before = db.calendarEvents.find((x) => x.id === id);
    if (!before || before.active === false) return db;
    return withAudit({ ...db, calendarEvents: db.calendarEvents.map((x) => (x.id === id ? bumped({ ...x, active: false }, at, actorOf(db)) : x)) }, at, {
      entityType: "Calendar Event",
      entityId: id,
      entityName: before.title,
      action: "Deactivated",
      changes: [{ field: "On the calendar", oldValue: "Yes", newValue: "No" }],
    });
  });
}

/**
 * Brings in events from the company's calendar file. An event already here (same ID from their
 * calendar, or the same title on the same day) is updated rather than added twice.
 */
export async function importCalendarEvents(events: CalendarEventInput[], source: string): Promise<{ added: number; updated: number; same: number }> {
  await simulate();
  need("settings", "workorders");
  const at = now();
  const res = { added: 0, updated: 0, same: 0 };
  update((db0) => {
    let db = db0;
    const list = [...db.calendarEvents];
    const changesLog: AuditChange[] = [];
    for (const raw of events) {
      let e: CalendarEventInput;
      try {
        e = checkEvent(raw);
      } catch {
        continue;
      }
      const i = list.findIndex((x) => (e.externalId && x.externalId === e.externalId) || (x.title.toLowerCase() === e.title.toLowerCase() && x.start === e.start));
      if (i >= 0) {
        const before = list[i];
        if (before.active !== false && before.title === e.title && before.start === e.start && before.end === e.end && before.closed === e.closed && before.note === e.note) {
          res.same++;
          continue;
        }
        list[i] = bumped({ ...before, ...e, active: true }, at, actorOf(db));
        res.updated++;
        changesLog.push({ field: before.id, oldValue: `${before.title} ${before.start}`, newValue: `${e.title} ${e.start}` });
      } else {
        const id = nextSequentialId("EVT-", list.map((x) => x.id), 1);
        list.push({ id, ...e, active: true, ...created(at, actorOf(db)) });
        res.added++;
        changesLog.push({ field: id, oldValue: "—", newValue: `${e.title} ${e.start}${e.end ? ` – ${e.end}` : ""}${e.closed ? " (closed)" : ""}` });
      }
    }
    if (!changesLog.length) return db;
    db = { ...db, calendarEvents: list };
    return withAudit(db, at, {
      entityType: "Calendar Event",
      entityId: "import",
      entityName: `Calendar import from ${source}`,
      action: "Imported",
      changes: changesLog.slice(0, 200),
    });
  });
  return res;
}

// ---------------------------------------------------------------------------------------------
// Due notices
// ---------------------------------------------------------------------------------------------

/** Logs a round of due notices (sent, or opened as drafts) in the history. */
export async function recordNoticesSent(how: "sent" | "drafted", lines: { department: string; to: string; overdue: number; dueSoon: number }[]): Promise<void> {
  await simulate();
  need("notices");
  if (!lines.length) return;
  const at = now();
  update((db) =>
    withAudit({ ...db, settings: { ...db.settings, lastNoticeAt: at } }, at, {
      entityType: "Settings",
      entityId: "due-notices",
      entityName: how === "sent" ? "Due notices emailed" : "Due notices drafted",
      action: "Updated",
      changes: lines.map((l) => ({ field: l.department, oldValue: l.to || "—", newValue: `${l.overdue} overdue, ${l.dueSoon} coming due` })),
    })
  );
}
