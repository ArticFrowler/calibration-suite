/**
 * The data the screens work from (C1).
 *
 * Screens never touch this directly: they read through the hooks in ./hooks.ts and change data
 * only through the functions in ./api.ts. In the desktop app ./persist.ts loads it from the
 * database at start-up and saves every change back; in a plain browser (development, tests) it
 * starts from the example data and lives in memory.
 */
import {
  Accreditation,
  AlertDismissal,
  AlertHandled,
  ExternalConnection,
  SyncFeed,
  SyncLink,
  AppSettings,
  AssetEvent,
  Attachment,
  AuditRevision,
  CalibrationAsset,
  CalibrationDraft,
  CalibrationRecord,
  CalibrationSheetTemplate,
  CheckOut,
  Contractor,
  Department,
  Device,
  EquipmentType,
  IntervalChange,
  Location,
  Note,
  Person,
  Procedure,
  SendOut,
  UncertaintyTable,
  UncertaintyBudget,
  ApiKey,
  CalendarEvent,
  Role,
  User,
  WorkOrder,
  PurchaseOrder,
  Invoice,
} from "../types/metrology";
import {
  SEED_BUDGETS,
  SEED_ACCREDITATIONS,
  SEED_ASSETS,
  SEED_AUDIT_LOG,
  SEED_CONTRACTORS,
  SEED_PROCEDURES,
  SEED_DEPARTMENTS,
  SEED_LOCATIONS,
  SEED_PEOPLE,
  SEED_RECORDS,
  SEED_SETTINGS,
  SEED_TAXONOMY,
  SEED_TEMPLATES,
  SEED_UNCERTAINTY_TABLES,
  SEED_USERS,
  SEED_ROLES,
  SEED_PURCHASE_ORDERS,
  SEED_INVOICES,
} from "../mocks/seed";

export interface DbState {
  users: User[];
  /** Levels of access (what each can change, which gauges it sees). */
  roles: Role[];
  /** Keys for the local API (the keys themselves are kept hashed on the Rust side). */
  apiKeys: ApiKey[];
  currentUserId: string;
  people: Person[];
  departments: Department[];
  locations: Location[];
  accreditations: Accreditation[];
  taxonomy: EquipmentType[];
  assets: CalibrationAsset[];
  contractors: Contractor[];
  templates: CalibrationSheetTemplate[];
  /** Earlier template revisions, kept as history (I1). */
  templateHistory: CalibrationSheetTemplate[];
  uncertaintyTables: UncertaintyTable[];
  uncertaintyBudgets: UncertaintyBudget[];
  procedures: Procedure[];
  drafts: CalibrationDraft[];
  records: CalibrationRecord[];
  auditLog: AuditRevision[];
  workOrders: WorkOrder[];
  purchaseOrders: PurchaseOrder[];
  invoices: Invoice[];
  sendOuts: SendOut[];
  checkOuts: CheckOut[];
  assetEvents: AssetEvent[];
  intervalChanges: IntervalChange[];
  attachments: Attachment[];
  notes: Note[];
  devices: Device[];
  settings: AppSettings;
  alertDismissals: AlertDismissal[];
  alertHandled: AlertHandled[];
  /** Other databases and what moves between them and this one. */
  connections: ExternalConnection[];
  syncFeeds: SyncFeed[];
  syncLinks: SyncLink[];
  /** Plant calendar: shutdowns, holidays and events (typed in or from their calendar). */
  calendarEvents: CalendarEvent[];
  /** About this PC's database (not saved): set by ./persist.ts in the desktop app. */
  system?: { desktop: boolean; lastBackupAt?: string; createdAt?: string };
}

/** The example data the app ships with. */
export function exampleState(): DbState {
  return initialState();
}

/**
 * A new, empty lab: one administrator, the standard equipment types and default settings, and
 * nothing else.
 */
export function emptyState(): DbState {
  const s = initialState();
  const admin = { ...s.users[0], name: "Administrator" };
  return {
    ...s,
    users: [admin],
    currentUserId: admin.id,
    people: [],
    departments: [],
    locations: [],
    accreditations: [],
    assets: [],
    contractors: [],
    templates: [],
    templateHistory: [],
    uncertaintyTables: [],
    uncertaintyBudgets: [],
    procedures: [],
    drafts: [],
    records: [],
    auditLog: [],
    workOrders: [],
    purchaseOrders: [],
    invoices: [],
    sendOuts: [],
    checkOuts: [],
    assetEvents: [],
    intervalChanges: [],
    attachments: [],
    notes: [],
    devices: [],
    alertDismissals: [],
    alertHandled: [],
    connections: [],
    syncFeeds: [],
    syncLinks: [],
    calendarEvents: [],
  };
}

function initialState(): DbState {
  return {
    users: SEED_USERS,
    roles: SEED_ROLES,
    apiKeys: [],
    currentUserId: SEED_USERS[0].id,
    people: SEED_PEOPLE,
    departments: SEED_DEPARTMENTS,
    locations: SEED_LOCATIONS,
    accreditations: SEED_ACCREDITATIONS,
    taxonomy: SEED_TAXONOMY,
    assets: SEED_ASSETS,
    contractors: SEED_CONTRACTORS,
    templates: SEED_TEMPLATES,
    templateHistory: [],
    uncertaintyTables: SEED_UNCERTAINTY_TABLES,
    uncertaintyBudgets: SEED_BUDGETS,
    procedures: SEED_PROCEDURES,
    drafts: [],
    records: SEED_RECORDS,
    auditLog: SEED_AUDIT_LOG,
    workOrders: [],
    purchaseOrders: SEED_PURCHASE_ORDERS,
    invoices: SEED_INVOICES,
    sendOuts: [],
    checkOuts: [],
    assetEvents: [],
    intervalChanges: [],
    attachments: [],
    notes: [],
    devices: [],
    settings: SEED_SETTINGS,
    alertDismissals: [],
    alertHandled: [],
    connections: [],
    syncFeeds: [],
    syncLinks: [],
    calendarEvents: [],
  };
}

let state: DbState = initialState();
const listeners = new Set<() => void>();

export function getState(): DbState {
  return state;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Replaces the state with a new object (never mutates), then tells every subscriber. */
export function update(change: (db: DbState) => DbState): void {
  state = change(state);
  listeners.forEach((l) => l());
}

/** Swaps in a whole state (loaded from the database). Subscribers are told; nothing is saved. */
export function replaceState(next: DbState): void {
  state = next;
  listeners.forEach((l) => l());
}
