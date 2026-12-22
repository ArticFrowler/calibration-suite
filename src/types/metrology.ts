/**
 * Data model for the calibration suite.
 *
 * Rules that apply to every type here:
 * - Links between things are stored as IDs, never as copied names. Records and certificates keep
 *   a dated text snapshot of names as well (what was true on the day), but link by ID too (I9).
 * - Nothing is deleted. Things are marked inactive (`active: false`) and hidden behind a toggle.
 * - Every stored item carries `Meta`: a version that each save raises and who/when it changed,
 *   so a shared database (G1b) can come later without reworking anything.
 * - Field names match what Rust's serde will send with `#[serde(rename_all = "camelCase")]`.
 * - Dates are "YYYY-MM-DD"; date-times are "YYYY-MM-DD HH:MM:SS" (local time).
 * - Money is stored as whole cents (integers), never floats.
 */

// ---------------------------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------------------------

export interface Meta {
  /** Raised by 1 on every save. Used later to stop two PCs overwriting each other (G1b). */
  version: number;
  createdAt: string;
  createdBy: string; // User ID
  updatedAt: string;
  updatedBy: string; // User ID
}

/** Things that can own attachments, notes and audit entries. */
export type EntityType =
  | "Asset"
  | "Contractor"
  | "Sheet Template"
  | "Taxonomy"
  | "Calibration Record"
  | "Send-out"
  | "Uncertainty Table"
  | "Uncertainty Budget"
  | "Work Order"
  | "Purchase Order"
  | "Invoice"
  | "User"
  | "Person"
  | "Department"
  | "Location"
  | "Accreditation"
  | "Procedure"
  | "Calibration Draft"
  | "Settings"
  | "Connection"
  | "Sync Feed"
  | "Role"
  | "API Key"
  | "Calendar Event";

export interface EntityRef {
  type: EntityType;
  id: string;
}

// ---------------------------------------------------------------------------------------------
// Users, people and managed lists (G1, D14, I3, G6)
// ---------------------------------------------------------------------------------------------

/** Older fixed roles, kept so databases saved before roles existed still load (mapped to a Role). */
export type UserRole = "Manager" | "Technician" | "Viewer";

/**
 * What a role lets its users change. Seeing is never a permission of its own: everyone can see
 * what their role's data scope lets them see.
 */
export type Permission =
  | "assets.edit"
  | "calibrate"
  | "review"
  | "sendouts"
  | "workorders"
  | "purchasing"
  | "library"
  | "lists"
  | "audit"
  | "loans"
  | "extend"
  | "notices"
  | "settings"
  | "connections"
  | "backups"
  | "users";

/**
 * Which gauges a role's users see:
 *  - all: every asset
 *  - department: assets in the user's department
 *  - mine: assets the user owns (their linked person is the owner)
 * Records, send-outs, work orders, notes and history follow the assets.
 */
export type DataScope = "all" | "department" | "mine";

/** A level of access, set up by whoever manages users. */
export interface Role extends Meta {
  id: string;
  name: string;
  description?: string;
  permissions: Permission[];
  /** Permissions added in later versions this role has already been offered (so removing one sticks). */
  offered?: Permission[];
  scope: DataScope;
  active: boolean;
}

/** Someone who uses the app. Every save stores the current user's ID. */
export interface User extends Meta {
  id: string;
  name: string;
  /** Their level of access. */
  roleId: string;
  /** Older databases only: the fixed role before roles existed. */
  role?: UserRole;
  /** The person record for this user, if they also own gauges. */
  personId?: string;
  /** Their department, for department-scoped roles. Blank = their person's department. */
  departmentId?: string;
  active: boolean;
}

/** A key another program uses to reach the local API. It acts as its user, with that user's role. */
export interface ApiKey extends Meta {
  id: string;
  name: string;
  userId: string;
  /** First characters of the key, to tell keys apart. The key itself is never kept. */
  prefix: string;
  lastUsedAt?: string;
  active: boolean;
}

/** Someone who can own gauges (D14). Not necessarily an app user. */
export interface Person extends Meta {
  id: string;
  name: string;
  departmentId?: string;
  email?: string;
  /** The company's own number for them (from their employee database). */
  employeeNo?: string;
  active: boolean;
}

export interface Department extends Meta {
  id: string;
  name: string;
  /** The company's own code for it. */
  code?: string;
  headPersonId?: string;
  /** Who gets the due-gauge emails for this department (blank = its head). */
  email?: string;
  active: boolean;
}

/**
 * Something on the plant calendar: a shutdown, holiday or event, typed in or brought in from the
 * company's own calendar. Closed days are kept clear when planning calibration work.
 */
export interface CalendarEvent extends Meta {
  id: string;
  title: string;
  start: string;
  /** Last day (blank = one day). */
  end?: string;
  /** The plant is closed: no calibration work is planned on these days. */
  closed: boolean;
  note?: string;
  /** Its ID in the system it came from. */
  externalId?: string;
  active: boolean;
}

/** Structured location: building / room / shelf or bench (G6). */
/**
 * A place equipment is kept. Locations nest as deep as needed (Main Lab → Bay A → Shelf 02);
 * an asset points at the most specific one and shows the whole path, "Main Lab / Bay A / Shelf 02".
 */
export interface Location extends Meta {
  id: string;
  name: string;
  /** The location this one sits inside; none for a top-level site or building. */
  parentId?: string;
  active: boolean;
}

/** One entry in the Accreditations list in Settings (ISO/IEC 17025, NADCAP, ISO 9001…): a standard or level of accreditation, not the body that grants it. */
export interface Accreditation extends Meta {
  id: string;
  name: string;
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Equipment types
// ---------------------------------------------------------------------------------------------

/** How due dates are placed on the calendar (D15). */
export type DueDateStyle = "Exact day" | "End of week" | "End of month";

export interface EquipmentSubtype {
  id: string;
  name: string;
  dueDateStyle?: DueDateStyle;
  active?: boolean;
}

export interface EquipmentType {
  id: string;
  name: string;
  subtypes: EquipmentSubtype[];
  active?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------------------------

/** Whether the asset is in use at all. Anything but Active hides it from pickers and due lists. */
export type LifecycleStatus = "Active" | "In Storage" | "Out of Service" | "Lost" | "Retired" | "Inactive";

/** What calibration the asset needs (G5). */
export type CalRequirement =
  | "Calibration required"
  | "No calibration required"
  | "Calibrate before use"
  | "Limited calibration";

/** Where the asset physically is. */
export type CustodyKind = "In house" | "At contractor" | "Checked out";

/**
 * Calibration status, always worked out from the data by one shared function (domain/status.ts),
 * never typed in or stored.
 */
export type CalStatus =
  | "In Tolerance"
  | "Due Soon"
  | "Overdue"
  | "Out of Tolerance"
  | "Needs Review"
  | "No Cal Required"
  | "Calibrate Before Use"
  /** Calibrated and sealed; its calibration period starts when it's opened. */
  | "Sealed"
  | "Inactive";

/** Kept for older code: the status union screens filter on. */
export type ToleranceStatus = CalStatus;

/** A value with its unit, e.g. resolution 0.0001 in. */
export interface Quantity {
  value: number;
  unit: string;
}

export interface CalibrationAsset extends Meta {
  /** Human-facing asset tag, e.g. CAL-1001. Never reused or renumbered. */
  id: string;
  /** Second identifier that never changes (a UUID), separate from the editable asset ID. */
  uuid: string;
  name: string;
  manufacturer: string;
  model: string;
  serial: string;

  typeId: string;
  subtypeId: string;
  departmentId?: string;
  /** The gauge's owner: a person (D14). */
  ownerPersonId?: string;
  locationId?: string;

  lifecycle: LifecycleStatus;
  /** Why it went inactive / retired / lost. */
  lifecycleReason?: string;
  /** In Storage: where it's kept, so it can be found when it's needed again. */
  storageLocationId?: string;
  /** Sealed after calibration on this date; due dates wait until it's opened. */
  sealedSince?: string;
  /** When it was last opened from a seal: its calibration period started then. */
  unsealedOn?: string;
  /** Due-date extensions, newest last. */
  extensions?: { from: string; to: string; reason: string; by: string; at: string }[];
  calRequirement: CalRequirement;
  /** What's limited, when calRequirement is "Limited calibration". */
  limitedCalNote?: string;

  /** Marked as a reference standard: can be picked in a run and carries an uncertainty table (G2). */
  isStandard: boolean;

  /**
   * Smallest step the unit reads. Combined with CPU to give MU (D10).
   * Blank for fixed gauges (pins, gauge blocks). A template row can override it per point.
   */
  resolution?: Quantity;

  /** Calibrated in house or by a contractor. */
  calibrationProvider: "Internal" | "External";
  assignedContractorId?: string;
  custody: CustodyKind;
  /** Contractor holding it, when custody is "At contractor". */
  custodyContractorId?: string;

  /** Accreditations a calibration of this asset must be done under (Part E item 6). */
  accreditationsRequired: string[]; // Accreditation IDs

  intervalMonths: number;
  dueDateStyle?: DueDateStyle;
  /** Set by the certify chain from the latest record. Empty = never calibrated in this app. */
  lastCal: string;
  dueDate: string;
  /** Result of the latest calibration, kept so status can be worked out without loading records. */
  lastResult?: "Pass" | "Adjusted & Pass" | "Fail";
  needsReview?: boolean;

  /** Barcode / RFID tag ID (D14). */
  rfidTag?: string;
  /** The asset's ID in a system it was imported from (G1c), so a second import updates it. */
  legacyId?: string;

  /** Asset this one replaced / was replaced by (Part F step 9). */
  replacesAssetId?: string;
  replacedByAssetId?: string;

  /** Expected price of one outside cal, used to fill in the PO line when it's sent out. Whole cents.
      Actual spending is on purchase orders and invoices (Part F). */
  estimatedCostCents?: number;
  /** Old single "actual cost"; only on items received before Purchasing existed. */
  actualCostCents?: number;
  externalDueDate?: string;
}

// ---------------------------------------------------------------------------------------------
// Contractors (Customers were dropped, I8)
// ---------------------------------------------------------------------------------------------

export type ContactRole =
  | "Quality Manager"
  | "Site Coordinator"
  | "Billing & PO"
  | "Lead Metrologist"
  | "Receiving / Logistics";

export interface ContractorSite {
  id: string;
  label: string;
  address: string;
  cityStateZip: string;
  isPrimary?: boolean;
  active: boolean;
}

export interface ContractorContact {
  id: string;
  name: string;
  role: ContactRole | string;
  email: string;
  phone?: string;
  /** Site ID, or "ALL". */
  locationId: string;
  active: boolean;
}

export interface AccreditationHeld {
  accreditationId: string;
  /** The body that granted it (A2LA, ANAB…). */
  body?: string;
  certNumber?: string;
  expiryDate?: string;
  attachmentId?: string;
  /** File name of the accreditation certificate, until the Rust side stores the file (H2). */
  certFileName?: string;
}

/** What a vendor is to you (Part F step 1). */
export type VendorKind = "Cal contractor" | "Supplier" | "Both";

/** How long you have to pay an invoice (Part F). */
export type PaymentTerms = "Due on receipt" | "NET-10" | "NET-15" | "NET-30" | "NET-45" | "NET-60" | "NET-90";
export const PAYMENT_TERMS: PaymentTerms[] = ["Due on receipt", "NET-10", "NET-15", "NET-30", "NET-45", "NET-60", "NET-90"];

/** A vendor: anyone you pay. Calibration contractors are vendors; so are suppliers. */
export interface Contractor extends Meta {
  id: string;
  name: string;
  /** Calibration contractor, supplier of equipment and parts, or both. */
  vendorKind: VendorKind;
  /** The contractor's own account / vendor code for you. */
  accountCode: string;
  paymentTerms: PaymentTerms;
  accreditationsHeld: AccreditationHeld[];
  locations: ContractorSite[];
  contacts: ContractorContact[];
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Sheet templates
// ---------------------------------------------------------------------------------------------

export type SheetArchetype =
  | "Dimensional"
  | "Electrical / Multifunction"
  | "Pressure / Pneumatic"
  | "Mechanical / Torque"
  | "RF & Microwave"
  | "Temperature / RTD"
  | "Generic Custom";

/**
 * Which way the tolerance goes from nominal: both ways (±T), plus only (nominal to nominal + T,
 * e.g. a plus pin) or minus only (nominal − T to nominal).
 */
export type ToleranceDirection = "±" | "+" | "-";

/**
 * What a sheet row is:
 * - datapoint: a reading judged against a tolerance
 * - label: a heading or note between points
 * - check: a pass/fail check, e.g. a function or visual check
 * - input: a value written down but not judged (wire size, pitch, temperature), used by formulas
 * - calc: worked out from other rows by a formula (thread plug pitch diameter, averages…); judged
 *   when it has a tolerance
 */
export type RowKind = "datapoint" | "label" | "check" | "input" | "calc";

export interface TemplateRow {
  id: string;
  rowKind: RowKind;
  /** Short name other rows' formulas use for this row's reading, e.g. M, W, P. */
  tag?: string;
  /** Calculated rows: the formula, using other rows' tags. */
  formula?: string;
  /** Entered-value rows: filled in at the start of a run (e.g. the wire size), still editable. */
  presetValue?: number;
  parameter: string;
  inputNominal: number;
  inputUnit: string;
  outputNominal: number;
  outputUnit: string;
  outputFormula?: string;
  fullScale?: number;
  toleranceSpec: string;
  /** Blank = ± (both ways). */
  toleranceDirection?: ToleranceDirection;
  /**
   * Resolution for this point, in the output unit. Overrides the asset's resolution where one
   * range of an instrument reads finer than another. Blank = use the asset's.
   */
  resolution?: number;
  instructions?: string;
}

export type SheetRow = TemplateRow;

export interface SheetSection {
  id: string;
  functionName: string;
  rows: TemplateRow[];
  /** The unit under test's side of MU for this section (the standard's side is the CPU from its table). */
  uut?: UutUncertainty;
}

/**
 * What the unit under test adds to the measurement uncertainty, set on the datasheet because it
 * depends on the kind of instrument, not on the standard. MU = k × √(u_CPU² + u_resolution² + Σ u_factor²).
 */
export interface UutUncertainty {
  /** How the unit is read: a digital display (±½ digit, rectangular) or an analog scale (read by eye, triangular). */
  readout?: "digital" | "analog";
  /** Other effects of this kind of unit: repeatability, hysteresis, zero drift, parallax… */
  factors?: UutFactor[];
}

export interface UutFactor {
  id: string;
  name: string;
  /** Half-width or standard deviation, like a tolerance: "0.0001", "0.02%rdg", "0.5%FS + 0.001". */
  value: string;
  distribution: Distribution;
}

/** One kind of standard a sheet needs. */
export interface StandardNeed {
  id: string;
  typeId: string;
  /** Blank = any subtype of the type. */
  subtypeId?: string;
  /** What it must be good to, as written, e.g. "0.00002 in" or "4:1 TUR". */
  accuracy?: string;
  /** Which sections or points use it, e.g. "Diameter" or "Setting the ULM". */
  usedFor?: string;
}

export interface CalibrationSheetTemplate extends Meta {
  id: string;
  name: string;
  archetype: SheetArchetype;
  make: string;
  model: string;
  /** Raised on every save; earlier revisions are kept in template history (I1). */
  revision: number;
  revisionNote?: string;
  typeId: string;
  subtypeId: string;
  /** Department that owns this kind of sheet, for grouping the list (D4 step 5). */
  departmentId?: string;
  /** The procedure this sheet follows (from the Procedures list, I4). */
  procedureId?: string;
  /** Standard the run suggests (a standard asset's ID, I4). */
  recommendedStandardId?: string;
  /** Dimensional items that can be sealed after calibration (offered on the run). */
  canBeSealed?: boolean;
  /** Kept as text for older templates; prefer recommendedStandardId. */
  recommendedStandard?: string;
  /**
   * The standards this sheet needs, by kind rather than by one asset: e.g. a length measuring
   * machine plus a gauge block set. Any in-date standard of that type/subtype fits.
   */
  standardNeeds?: StandardNeed[];
  /** How long one unit takes on this sheet, in minutes (bench time). Every unit of the same model
      should take about the same, so planning adds these up to fill a day (H4). */
  minutesPerUnit?: number;
  updatedAtText?: string;
  sections: SheetSection[];
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Uncertainty tables (D10, D11)
// ---------------------------------------------------------------------------------------------

/**
 * One row of a standard's uncertainty table. The value is the CALIBRATION PROCESS UNCERTAINTY
 * (CPU): the standards and method only, copied from the budget workbook's CPU line.
 * The item's own resolution is added during the run to give MU.
 */
export interface UncertaintyEntry {
  id: string;
  /** Matches the sheet section's function name, e.g. "DC Voltage". */
  functionName: string;
  rangeLow: number;
  rangeHigh: number;
  unit: string;
  /** Expanded CPU written like a tolerance spec, e.g. "0.0004%rdg + 2µV". */
  cpuSpec: string;
  /** Coverage factor of cpuSpec. */
  k: number;
  source: string;
  /** The budget this entry's CPU came from, when it was sent from one. */
  budgetId?: string;
  /**
   * Set when this CPU is for the table's standard used TOGETHER with these others (e.g. a super
   * micrometer with gauge blocks). Runs use it when a function's standards are exactly that set.
   */
  withStandards?: string[];
  /**
   * A modular budget's snapshot: the CPU is worked out at each point from it and the run's inputs
   * (pitch, wire size…); cpuSpec is then the value at the budget's default inputs.
   */
  liveBudget?: LiveBudget;
  attachmentId?: string;
  active: boolean;
}

export interface UncertaintyTable extends Meta {
  id: string;
  standardAssetId: string;
  /** Each save makes a new version; old versions stay as inactive history. */
  tableVersion: number;
  effectiveDate: string;
  reviewByDate?: string;
  note?: string;
  entries: UncertaintyEntry[];
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Uncertainty budgets (GUM): the workings behind a table entry's CPU
// ---------------------------------------------------------------------------------------------

export type Distribution = "normal" | "rectangular" | "triangular" | "u-shaped";

/** How a contributor's value is given. */
export type ContributorInput =
  /** A limit or stated value, written like a spec: "0.0002", "5ppm + 1µV", "0.02%rdg". */
  | "spec"
  /** Percent of reading (for absolute budgets). */
  | "percent"
  /** Repeated readings (Type A): standard deviation, of the mean of `meanOf` when the run averages. */
  | "readings"
  /** RF mismatch from source and load |Γ|. */
  | "mismatch"
  /** Thermal expansion: length × α × ΔT. */
  | "thermal"
  /** A formula of the budget's inputs and L (the point), e.g. "11 + 1.5*W" in the contributor's unit. */
  | "formula";

/**
 * Sourced: from a published document (certificate, spec sheet, standard). User: the lab's own
 * setting or measurement. Assumption: a reasonable starting value, not sourced. Placeholder: to be
 * replaced with measured data.
 */
export type ContributorBasis = "Sourced" | "User" | "Assumption" | "Placeholder";

export interface BudgetContributor {
  id: string;
  name: string;
  /** Standard, Method, Environment, Unit under test, Operator… */
  category: string;
  input: ContributorInput;
  value?: string;
  /** Unit of plain numbers in `value`; blank = the budget's unit. */
  unit?: string;
  readings?: string;
  meanOf?: number;
  gammaSource?: number;
  gammaLoad?: number;
  /** Thermal: length (blank = the point being evaluated), α in 1/°C, ΔT in °C. */
  length?: number;
  alpha?: number;
  deltaT?: number;
  distribution: Distribution;
  /** For normal: the k the value was stated at. */
  k?: number;
  /** Replaces the distribution's divisor. */
  divisorOverride?: number;
  /** Sensitivity coefficient (default 1). */
  sensitivity?: number;
  /** Sensitivity as a formula of the budget's inputs (used instead of `sensitivity`). */
  sensitivityFormula?: string;
  /** Degrees of freedom; blank = infinite (Type B). Type A from readings is n − 1. */
  dof?: number;
  /** False for the unit under test's own resolution: in the full MU, not in the CPU. */
  inCpu?: boolean;
  /** Where the value comes from, so placeholders get replaced before the budget is relied on. */
  basis?: ContributorBasis;
  /** Document, clause and revision the value or treatment comes from. */
  reference?: string;
  /** What the contributor means, in plain words. */
  note?: string;
  active?: boolean;
}

/**
 * An input a modular budget is worked out from: a fixed value, a formula of earlier inputs and L,
 * or filled in by each calibration from the sheet (a row tagged with the same name) or from the
 * item's thread designation (TPI and D, e.g. "1/4-20 UNC-2B").
 */
export interface BudgetInput {
  /** Used in formulas; matched to sheet row tags case-insensitively. */
  name: string;
  label: string;
  unit?: string;
  /** Value when nothing else gives one. */
  value?: number;
  /** Worked out from earlier inputs and L when the run doesn't give it. */
  formula?: string;
  note?: string;
}

/** What a live table entry needs to work its CPU out at each point (a snapshot of the budget). */
export type LiveBudget = Pick<UncertaintyBudget, "id" | "version" | "name" | "unit" | "kMode" | "fixedK" | "contributors" | "inputs">;

export interface UncertaintyBudget extends Meta {
  id: string;
  name: string;
  /** The standard whose table this budget supplies (optional while drafting). */
  standardAssetId?: string;
  /** Other standards used with it in this measurement; the CPU applies to the set together. */
  withStandardIds?: string[];
  functionName: string;
  /** Range the budget covers; worked out at both ends. */
  rangeLow: number;
  rangeHigh: number;
  /** Unit everything is combined in; "%" for a relative budget. */
  unit: string;
  kMode: "veff" | "fixed";
  fixedK?: number;
  contributors: BudgetContributor[];
  /** Unit results are shown in (e.g. µin for a budget kept in inches); blank = the budget's unit. */
  displayUnit?: string;
  /** Modular budget: inputs the contributors are worked out from at each point. */
  inputs?: BudgetInput[];
  /** How the measurement is made, what L is, what the budget assumes. */
  method?: string;
  /** Governing documents (standards, GUM, procedures). */
  documents?: string;
  note?: string;
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Procedures (I4)
// ---------------------------------------------------------------------------------------------

/** A written calibration procedure. Sheets point at one; its SOP file opens from the run. */
export interface Procedure extends Meta {
  id: string;
  /** Document number, e.g. PROC-ELEC-008. */
  number: string;
  title: string;
  /** Document revision as printed on it, e.g. "C". */
  revision: string;
  /** The SOP file (an attachment owned by this procedure). */
  sopAttachmentId?: string;
  note?: string;
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Calibration run drafts and sessions (B8, D6 steps 6-9)
// ---------------------------------------------------------------------------------------------

/**
 * One stretch of data entry: from the first edit until the run goes idle, is saved or finalized.
 * Logged with a short text snapshot of the rows really changed in it.
 */
export interface RunSession {
  userId: string;
  startedAt: string;
  endedAt: string;
  /** Rows whose values differ from the start of the session (changed back = not counted). */
  rowsEdited: number;
  /** One per edited row: the row and its values before and after the session. */
  snapshot: { point: string; before: string; after: string }[];
  endedBy: "Idle" | "Saved" | "Closed" | "Finalized";
}

/** A calibration in progress, saved so it can be resumed. One per asset. */
export interface CalibrationDraft extends Meta {
  id: string;
  assetId: string;
  templateId: string;
  templateRevision: number;
  /** First standard chosen; points with no standard of their own use it. */
  runStandardId: string;
  /** The sheet's points with readings so far (typed CPU is on each point). */
  points: TestPoint[];
  tempC: string;
  humidityPct: string;
  tempEndC: string;
  humidityEndPct: string;
  notes: string;
  /** Reopened from a record to correct it: that record, the reason, and its original date. */
  correctsRecordId?: string;
  correctionNote?: string;
  originalDate?: string;
  startedAt: string;
  /** Seconds of data entry so far, across sessions. */
  elapsedSeconds: number;
  technicianId: string;
  sessions: RunSession[];
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Calibration records
// ---------------------------------------------------------------------------------------------

/** Result of one reading against its tolerance. */
export type PointResult = "Pass" | "Guardband" | "Fail";

/** PoC flag on a reading that is inside tolerance (D9). */
export type GuardbandFlag = "Warning" | "Needs review";

/** Where a reading came from (G13). */
export type ReadingSource = "Typed" | "Instrument" | "Import";

/** Where a point's CPU came from. */
export type CpuSource =
  | { kind: "Table"; tableId: string; tableVersion: number; entryId: string; inputs?: Record<string, number> }
  | { kind: "Typed"; userId: string }
  /** Several standards used together, each from its own table, combined by root-sum-square at k = 2. */
  | { kind: "Combined"; parts: { standardId: string; tableId: string; tableVersion: number; entryId: string }[] }
  | { kind: "None" };

export interface TestPoint {
  id: string;
  sectionName: string;
  /** The section's unit-under-test uncertainty, copied from the sheet (kept with the record). */
  uut?: UutUncertainty;
  rowKind: RowKind;
  /** Copied from the sheet row (input and calculated rows). */
  tag?: string;
  formula?: string;
  parameter: string;
  nominal: number;
  unit: string;
  tolerancePlusMinus: number;
  toleranceSpec: string;
  /** Blank = ±. With low and high limits saved, certificates never re-work them out. */
  toleranceDirection?: ToleranceDirection;
  lowLimit?: number;
  highLimit?: number;
  /** Range full scale from the template row, used by %FS tolerance terms. */
  fullScale?: number;

  /** Standard used for this point (asset ID): the first of its function's standards. */
  referenceAssetId?: string;
  /** Every standard used on this point's function, when there's more than one (e.g. super mic + gauge blocks). */
  referenceAssetIds?: string[];
  /** Snapshot of every standard used (cert, due, accreditation) at finalize. */
  standardsSnapshot?: { id: string; cert?: string; due?: string; has17025?: boolean }[];
  /** Snapshot at the time: the standard's cert number and due date (G2 step 7). */
  standardCertSnapshot?: string;
  standardDueSnapshot?: string;
  /** Whether the standard had ISO/IEC 17025 status, from its own latest cal (G2 step 10). */
  standardHas17025?: boolean;

  asFound: string;
  asLeft: string;
  asFoundSource?: ReadingSource;
  asLeftSource?: ReadingSource;
  deviceId?: string;

  /** Expanded calibration process uncertainty, in the point's unit. */
  cpu?: number;
  /** Coverage factor the CPU was stated at. */
  cpuK?: number;
  cpuSource?: CpuSource;
  /** Resolution used for this point, in the point's unit (asset's, or the template row's). */
  resolution?: number;
  /** Coverage factor used for MU (2). */
  k?: number;
  /** Measurement uncertainty: k × √((CPU/cpuK)² + ((resolution/2)/√3)²). */
  mu?: number;
  /** Test uncertainty ratio, on CPU: tolerance span ÷ (2 × CPU). */
  tur?: number;
  /** Probability of conformance, 0–1, using MU, for As Found and As Left (D9). */
  poc?: number;
  pocFound?: number;
  /** Guardband flag from the PoC levels (D9): Warning below the warning level, Review below the review level. */
  flagFound?: GuardbandFlag;
  flagLeft?: GuardbandFlag;

  asFoundResult?: PointResult;
  asLeftResult?: PointResult;
  instructions?: string;
  /** While a run is open: CPU typed for a point no table entry covers. Not kept on the record. */
  cpuTyped?: string;
  /** While a run is open: why a calculated row can't be worked out. Not kept on the record. */
  calcError?: string;
}

export interface EnvironmentReading {
  tempC: number;
  humidityPct: number;
}

export interface CalibrationRecord extends Meta {
  /** Human-facing record number, e.g. REC-2026-1002. */
  recordId: string;
  /** Reopened and corrected: the record that replaced this one (this one is kept, inactive). */
  correctedBy?: string;
  /** This record corrects an earlier one, and why. */
  corrects?: string;
  correctionNote?: string;
  /** Voided (entered in error): why, and who (it's kept, inactive, never deleted). */
  voidReason?: string;
  uuid: string;
  /** CERT- + finalize date and time, made once at Finalize (Part E item 5). */
  certNumber: string;
  assetId: string;
  /** Snapshot of the asset on the day. */
  assetName: string;
  assetModel: string;
  serial: string;
  date: string;
  /** Snapshot of the technician's name, plus their user ID. */
  technician: string;
  technicianId?: string;
  /** The run draft this record finished, if it was saved as a draft along the way. */
  draftId?: string;
  /** Snapshot text of every standard used. Per-point links are on each point. */
  standardUsed: string;
  standardCert: string;
  /** Conditions at the start of the run. */
  tempC: number;
  humidityPct: number;
  conditionsEnd?: EnvironmentReading;
  durationSeconds?: number;
  overallStatus: "Pass" | "Adjusted & Pass" | "Fail";
  asFoundStatus?: "In Tolerance" | "Out of Tolerance";
  guardbandCount?: number;
  /** Points flagged Warning or Needs review (D9). */
  warningCount?: number;
  reviewCount?: number;
  /** The item was sealed after this calibration (sealable sheets only). */
  sealed?: boolean;
  needsReview?: boolean;
  /** Clearing Needs review (D9 step 10): who, when and why. */
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
  /** Every review done on this record (Needs Review tab): flagged readings, a failed as-found,
      or a standard it used that later failed (G9). */
  reviews?: RecordReview[];
  /** Next due date worked out when the record was saved. */
  nextDueDate?: string;
  /** Procedure followed, as it was on the day: "PROC-ELEC-008 Rev C". */
  procedureSnapshot?: string;
  notes?: string;
  /** Sheet template and revision used (I1). */
  templateId?: string;
  templateRevision?: number;
  workOrderId?: string;
  /** Done by a contractor (returned cert) rather than in house. */
  performedByContractorId?: string;
  /** Accreditations it was performed under (for a standard, decides its 17025 status). */
  performedUnderAccreditationIds?: string[];
  /** Settings in force at finalize, so later changes never rewrite old records (D9). */
  settingsSnapshot?: { uncertaintyOn: boolean; pocOn: boolean; warnLevel: number; reviewLevel: number };
  testPoints: TestPoint[];
  active: boolean;
}

/** Why a record is waiting for someone to look at it. */
export type ReviewKind = "Flagged readings" | "Out of tolerance" | "Used a failed standard";

export interface RecordReview {
  kind: ReviewKind;
  /** For "Used a failed standard": the standard's failed record. */
  standardRecordId?: string;
  by: string;
  at: string;
  note: string;
}

// ---------------------------------------------------------------------------------------------
// Work orders, custody, events (H3, B3, G10, D15)
// ---------------------------------------------------------------------------------------------

export type WorkOrderStatus = "Planned" | "In progress" | "Done" | "Cancelled";

export interface WorkOrderLine {
  assetId: string;
  /** The day this item is planned for, on a work order spanning several days (blank = the work order's start). */
  plannedDate?: string;
  recordId?: string;
  skippedReason?: string;
}

export interface WorkOrder extends Meta {
  id: string;
  number: string;
  /** First day of the work order. */
  plannedDate: string;
  /** Last day, when it spans several days (each line carries its own day). */
  endDate?: string;
  assigneeUserId?: string;
  status: WorkOrderStatus;
  lines: WorkOrderLine[];
  /** For an outside-cal send-out. */
  contractorId?: string;
  purchaseOrderId?: string;
  note?: string;
  cancelledReason?: string;
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Purchasing (Part F): purchase orders and invoices. Record keeping only; money in whole cents.
// ---------------------------------------------------------------------------------------------

export type PoStatus = "Open" | "Partly received" | "Received" | "Closed" | "Cancelled";
export type PoLineKind = "Calibration" | "Purchase" | "Repair" | "Other";

export interface PoLine {
  id: string;
  kind: PoLineKind;
  description: string;
  qty: number;
  unitPriceCents: number;
  /** The asset it's for (a cal, a repair), or the asset bought on it once created. */
  assetId?: string;
  /** For an outside cal: the send-out line it pays for. Receiving that send-out line receives this. */
  sendOutId?: string;
  receivedQty: number;
  receivedAt?: string;
  /** Replace flow (step 9): the asset this purchase replaces, and the assets made from the line
      (one per unit received). */
  replacesAssetId?: string;
  createdAssetIds?: string[];
}

export interface PurchaseOrder extends Meta {
  id: string;
  /** PO-2026-1001. The vendor puts it on their invoice. */
  number: string;
  vendorId: string;
  orderDate: string;
  status: PoStatus;
  lines: PoLine[];
  notes?: string;
  cancelledReason?: string;
  active: boolean;
}

export type InvoiceStatus = "Received" | "Approved" | "Paid" | "Disputed" | "Void";

export interface Invoice extends Meta {
  id: string;
  vendorId: string;
  purchaseOrderId?: string;
  /** The vendor's own invoice number. */
  invoiceNumber: string;
  invoiceDate: string;
  /** From the invoice date and the vendor's payment terms (editable). */
  dueDate: string;
  amountCents: number;
  status: InvoiceStatus;
  approvedBy?: string;
  approvedAt?: string;
  paidDate?: string;
  /** Check number, transfer reference… */
  paymentRef?: string;
  disputeNote?: string;
  voidReason?: string;
  notes?: string;
  active: boolean;
}

/** Assets shipped to a contractor for calibration, and their return (D2 row 8). */
export type SendOutStatus = "Sent" | "Partly received" | "Received" | "Cancelled";

export interface SendOutLine {
  assetId: string;
  /** Set when the asset comes back. */
  receivedAt?: string;
  calDate?: string;
  result?: "Pass" | "Adjusted & Pass" | "Fail";
  asFoundStatus?: "In Tolerance" | "Out of Tolerance";
  /** The contractor's certificate number. */
  certNumber?: string;
  actualCostCents?: number;
  /** Accreditations the calibration was done under. */
  accreditationIds?: string[];
  recordId?: string;
  /** Cancelled before it came back (with a reason). */
  cancelledReason?: string;
}

export interface SendOut extends Meta {
  id: string;
  /** Human-facing number, e.g. SO-2026-1001. */
  number: string;
  contractorId: string;
  sentDate: string;
  expectedReturn?: string;
  /** Your PO number, typed or from the PO raised with it. */
  poNumber?: string;
  /** The PO raised with this send-out (Part F step 4). */
  purchaseOrderId?: string;
  carrier?: string;
  tracking?: string;
  notes?: string;
  workOrderId?: string;
  lines: SendOutLine[];
  status: SendOutStatus;
  active: boolean;
}

/** A gauge lent to someone (check out), until it comes back (check in). One row per loan. */
export interface CheckOut extends Meta {
  id: string;
  assetId: string;
  /** Who has it. */
  personId: string;
  outAt: string;
  /** When it should be back (YYYY-MM-DD). */
  expectedReturn?: string;
  note?: string;
  returnedAt?: string;
  /** Checked back in by (user ID). */
  returnedBy?: string;
  returnNote?: string;
  /** Came back damaged (a Damage event was logged). */
  returnedDamaged?: boolean;
}

export type AssetEventKind = "Repair" | "Adjustment" | "Damage" | "Inspection" | "Other";

export interface AssetEvent extends Meta {
  id: string;
  assetId: string;
  kind: AssetEventKind;
  date: string;
  description: string;
  costCents?: number;
  active: boolean;
}

export interface IntervalChange {
  id: string;
  assetId: string;
  oldMonths: number;
  newMonths: number;
  reason: string;
  approvedBy: string; // User ID
  at: string;
}

// ---------------------------------------------------------------------------------------------
// Attachments, notes, devices (H2, I2, G13)
// ---------------------------------------------------------------------------------------------

export type AttachmentKind =
  | "Invoice"
  | "Receipt"
  | "Email"
  | "Manual"
  | "Datasheet"
  | "Certificate"
  | "SOP"
  | "Photo"
  | "Budget"
  | "Other";

export interface Attachment extends Meta {
  id: string;
  owner: EntityRef;
  fileName: string;
  /** Size in bytes and type of the uploaded file. */
  size?: number;
  mimeType?: string;
  /** Where the Rust side stores the copy (named by ID). Empty until files are handled. */
  storedPath?: string;
  kind: AttachmentKind;
  note?: string;
  active: boolean;
}

/** Kept for older code: a document on an asset. */
export interface AssetDocument {
  id: string;
  name: string;
  docType: "Manual" | "Datasheet" | "Previous Cert" | "SOP";
  addedAt: string;
}

export interface Note extends Meta {
  id: string;
  owner: EntityRef;
  channel?: "Email" | "Phone" | "Portal" | "Bench Note";
  text: string;
  attachmentId?: string;
  active: boolean;
}

export interface Device extends Meta {
  id: string;
  name: string;
  assetId?: string;
  connection: "Serial" | "USB" | "Network" | "Keyboard";
  address?: string;
  driver?: string;
  active: boolean;
}

// ---------------------------------------------------------------------------------------------
// Audit log (D6)
// ---------------------------------------------------------------------------------------------

export interface AuditChange {
  field: string;
  oldValue: string;
  newValue: string;
}

export type AuditAction =
  | "Created"
  | "Updated"
  | "Certified"
  | "Deactivated"
  | "Reactivated"
  | "Imported"
  | "Checked out"
  | "Checked in"
  | "Alert dismissed";

export interface AuditRevision {
  id: string;
  timestamp: string;
  /** User ID and a snapshot of their name. */
  actorId: string;
  actor: string;
  entityType: EntityType | "Organization" | "Communication";
  entityId: string;
  entityName: string;
  action: AuditAction;
  /** How many entries this item has, including this one. */
  revisionNumber: number;
  changes: AuditChange[];
}

// ---------------------------------------------------------------------------------------------
// Alerts (D12). Worked out from the data, never typed in; only dismissals and history are stored.
// ---------------------------------------------------------------------------------------------

export type AlertKind =
  | "Overdue"
  | "Out of tolerance"
  | "Needs review"
  | "Coming due"
  | "Standard not usable"
  | "Uncertainty table"
  | "Contractor accreditation"
  | "At contractor too long"
  | "Invoice"
  | "Backup"
  | "Loan overdue";

export interface Alert {
  /** Stable key: the same situation always gives the same key, so a dismissal sticks to it.
      A worse situation (due soon → overdue) gives a new key, so it shows again. */
  key: string;
  kind: AlertKind;
  /** Lower = more urgent; the panel sorts by this. */
  severity: number;
  title: string;
  detail: string;
  /** What clicking the alert opens. */
  target: EntityRef;
}

export interface AlertDismissal {
  key: string;
  kind: AlertKind;
  title: string;
  userId: string;
  at: string;
}

/** An alert that cleared because it was handled (the asset was calibrated, etc.). */
export interface AlertHandled {
  key: string;
  kind: AlertKind;
  title: string;
  /** The user who made the change that cleared it. */
  userId: string;
  at: string;
}

// ---------------------------------------------------------------------------------------------
// Settings (D8)
// ---------------------------------------------------------------------------------------------

/** How dates are shown (inputs keep the system's own date picker). */
export type DateFormat = "2026-12-18" | "12/18/2026" | "18/12/2026" | "Dec 18, 2026";

export interface AppSettings {
  companyName: string;
  /** Printed under the company name on certificates (address, phone…). */
  companyAddress: string;
  /** Logo image (an attachment) printed at the top of certificates. */
  companyLogoId?: string;
  /** Appearance (D8). */
  dateFormat: DateFormat;
  /** The tab the app opens on. */
  landingTab: "dashboard" | "review" | "assets" | "calendar";
  theme: "Dark" | "Light" | "System";
  accent: "Indigo" | "Blue" | "Teal" | "Violet" | "Orange";
  /** Multiplies every text size; 1 = normal. */
  textScale: number;
  fontFamily: "System" | "Rounded" | "Serif" | "Mono";
  boldText: boolean;
  reduceMotion: boolean;
  /** "Due soon" window in days. */
  dueSoonDays: number;
  /** Warn this many days before a contractor's accreditation expires (D8). */
  accreditationWarnDays: number;
  /** An asset at a contractor longer than this (with no expected return date) raises an alert. */
  contractorReturnDays: number;
  /** Due-date style for assets and subtypes that don't set their own (D15). */
  defaultDueDateStyle: DueDateStyle;
  /** How many days ahead "Coming due" alerts appear (D8 row 11). */
  reminderLeadDays: number;
  /** Optional second, closer reminder in days (0 = off). */
  secondReminderDays: number;
  /** Longer lead time for reference standards and outside-cal assets (they need planning or shipping). */
  standardsLeadDays: number;
  outsideCalLeadDays: number;
  /** Show the "due soon" summary when the app starts (G7). */
  startupSummary: boolean;
  /** Alert kinds shown in the bell (D12). */
  alertKindsOff: AlertKind[];
  /** Pop-up above the bell when a new alert appears. */
  alertPopups: boolean;
  /** Days handled / dismissed alerts stay in the bell's Recent list. */
  alertRecentDays: number;
  /** Uncertainty switch (D10). */
  uncertaintyOn: boolean;
  /** Coverage factor for MU. */
  muK: number;
  /** Guardband / PoC switch and levels (D9); only usable with uncertainty on. */
  /** TUR below this shows in amber during runs and on certificates; 0 = don't mark. */
  turMinimum: number;
  pocOn: boolean;
  pocWarnLevel: number;
  pocReviewLevel: number;
  /** A calibration run left idle this many minutes is saved and its session closed (D6 step 8). */
  idleAutosaveMinutes: number;
  /** Calendar planning (H4): weeks "Suggest a plan" looks ahead, the most items on one day, how many
      days before its due date an item may be pulled forward, work days (0 = Sunday … 6 = Saturday)
      and days off (YYYY-MM-DD). */
  /** Purchasing (Part F). */
  defaultPaymentTerms: PaymentTerms;
  /** Unpaid invoices due within this many days show as due soon. */
  invoiceDueSoonDays: number;
  /** Shown before amounts, e.g. "$". */
  /** In-house bench time cost per hour, for the savings report (0 = leave labor out). */
  /** A sealed gauge comes due once it has been sealed this long. */
  sealedMaxAmount: number;
  sealedMaxUnit: "days" | "weeks" | "months" | "years";
  laborRatePerHour: number;
  /** Where backups go; blank = the app's own data folder. A network drive keeps them off this PC. */
  backupFolder: string;
  /** Take an automatic backup when the last one is older than this many hours (0 = never). */
  backupEveryHours: number;
  /** How many automatic backups to keep; manual ones are never removed. */
  backupKeep: number;
  /** A check-out's default loan length (days). */
  loanDays: number;
  /** Finalizing a calibration asks for the user's password (users without one confirm instead), or just a confirmation. */
  finalizeCheck: "password" | "confirm";
  /** Keep history this many years, then remove it (0 = keep forever). Only inactive items and old history go; nothing in use. */
  retentionYears: number;
  lastPurgeAt?: string;
  /** Due-gauge emails: sent through the company's mail server, or opened as drafts in the user's mail app. */
  emailMode: "draft" | "smtp";
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: "starttls" | "tls" | "none";
  /** Blank = the server takes mail without signing in (an internal relay). */
  smtpUser: string;
  /** Who the emails come from, e.g. "Calibration <cal@company.com>". */
  smtpFrom: string;
  /** Due notices list gauges overdue and coming due within this many days. */
  noticeDays: number;
  /** Copy each gauge's owner (when it has one with an email) on their department's notice. */
  noticeCcOwners: boolean;
  lastNoticeAt?: string;
  /** How gauge labels look, for everyone; the technician picks the tape size when printing. */
  label: LabelDesign;
  /** Overview boxes everyone sees (in this order), unless their role has its own list. */
  overviewBoxes: string[];
  /** Overview boxes for a role (by role ID). */
  overviewByRole: Record<string, string[]>;
  /** The local API (for other programs): on, its port, and whether other computers may reach it. */
  apiEnabled: boolean;
  apiPort: number;
  apiLan: boolean;
  currencySymbol: string;
  planWeeksAhead: number;
  dayLimitItems: number;
  /** Bench hours in a work day; plans keep each day's estimated time under it. 0 = no time limit. */
  dayHours: number;
  maxEarlyDays: number;
  workDays: number[];
  unavailableDays: string[];
}

/** Brother TZe tape widths, in inches. */
export type LabelTape = "0.375" | "0.5" | "0.75" | "1" | "1.5";

/** What can go on a gauge label. */
export type LabelField = "id" | "name" | "serial" | "calDate" | "dueDate" | "location" | "department" | "certNumber";

export interface LabelDesign {
  /** A heading line such as "CALIBRATED" (blank for none). */
  heading: string;
  /** The lines, in order. */
  fields: LabelField[];
  /** Show each line's caption ("Due", "Cal")? Off for the smallest tapes keeps the text larger. */
  captions: boolean;
  /** Label length in inches (along the tape); 0 = as long as the text needs. */
  lengthIn: number;
  /** Size picked when printing starts. */
  defaultTape: LabelTape;
  /** Dates on the label: the app's date format, or always this one. */
  dateStyle: "app" | "iso" | "us" | "short";
}

// ---------------------------------------------------------------------------------------------
// What screens get for an asset: the stored asset plus names and the worked-out status.
// ---------------------------------------------------------------------------------------------

export interface AssetView extends CalibrationAsset {
  status: CalStatus;
  department: string;
  toolOwner: string;
  location: string;
  typeName: string;
  subtypeName: string;
  contractorName?: string;
}

/** Old name still used by some screens. */
export type Organization = Contractor;

// ---------------------------------------------------------------------------------------------
// Connections to other systems (GAGEtrak, a company SQL database…) and the feeds that move data
// ---------------------------------------------------------------------------------------------

/** Kinds of database a connection can reach. A spreadsheet is an Excel workbook or a CSV file (each sheet a table). */
export type ConnectionKind = "sqlserver" | "postgres" | "mysql" | "sqlite" | "spreadsheet";

/**
 * Another database Calibration Suite reads from and writes to. Its password is never stored here:
 * it's kept in the system keyring (or, where there is none, in this PC's database), by this ID.
 */
export interface ExternalConnection extends Meta {
  id: string;
  name: string;
  kind: ConnectionKind;
  /** "gagetrak" suggests GAGEtrak's column names when mapping. */
  preset: "gagetrak" | "generic";
  host?: string;
  port?: number;
  /** SQL Server named instance, e.g. SQLEXPRESS. */
  instance?: string;
  database?: string;
  user?: string;
  /** SQLite: the database file. Spreadsheet: the .xlsx/.csv file. */
  file?: string;
  encrypt?: boolean;
  trustCert?: boolean;
  note?: string;
  active: boolean;
}

/** What a feed moves. Records (calibration results) only go out. */
export type SyncEntity = "assets" | "records" | "people" | "departments" | "locations" | "events";
/** in: their data into Calibration Suite; out: ours into theirs; both: whichever side changed. */
export type SyncDirection = "in" | "out" | "both";

/**
 * How their column is read and written:
 * text, number, date (any common format ↔ YYYY-MM-DD), money (dollars ↔ cents),
 * interval (a number plus an optional unit column ↔ months), lookup (names ↔ our lists),
 * status (their status words ↔ our lifecycle), bool.
 */
export type SyncTransform = "text" | "number" | "date" | "money" | "interval" | "lookup" | "status" | "bool";

export interface FieldMapping {
  /** Their column. */
  column: string;
  /** Our field (see SYNC_FIELDS). */
  field: string;
  transform: SyncTransform;
  /** interval: their column holding the unit (Days, Weeks, Months, Years). */
  unitColumn?: string;
  /** Only read in, or only written out (e.g. a computed column on their side). */
  only?: "in" | "out";
}

export interface SyncFeed extends Meta {
  id: string;
  name: string;
  connectionId: string;
  entity: SyncEntity;
  direction: SyncDirection;
  /** Where their rows are: a table or view (schema + table), or, for reading only, a query. */
  schema?: string;
  table?: string;
  query?: string;
  /** Their column and our field that identify the same item on both sides (e.g. Gage ID ↔ Asset ID). */
  keyColumn: string;
  keyField: string;
  mappings: FieldMapping[];
  /** Create our asset for a row only they have. */
  addNew: boolean;
  /** Insert a row of theirs for an item only we have. */
  addThere: boolean;
  /** Both sides changed the same field since the last run: who wins, or leave it for a person. */
  conflict: "theirs" | "ours" | "skip";
  /** Create missing types, locations, departments and custodians from their names when reading in. */
  createMissingLists: boolean;
  /** New assets read in get these when their row doesn't say. */
  defaults: { typeId?: string; subtypeId?: string; intervalMonths?: number; calibrationProvider?: "Internal" | "External" };
  /** Their status words to our lifecycle, e.g. { "OUT FOR CAL": "Active" }; built-in words cover the rest. */
  statusMap?: Record<string, string>;
  lastRunAt?: string;
  lastRunSummary?: string;
  active: boolean;
}

/**
 * What both sides held for one item after the last run, so the next run can tell which side
 * changed. Key: `${feedId}|${key}`.
 */
export interface SyncLink {
  id: string;
  feedId: string;
  key: string;
  /** Our item's ID (asset ID, record ID). */
  ourId: string;
  /** Field → value as compared (normalized text). */
  values: Record<string, string>;
  at: string;
}
