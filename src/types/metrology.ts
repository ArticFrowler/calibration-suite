export type OrgKind = "Customer" | "Contractor";

export type ToleranceStatus = "In Tolerance" | "Due Soon" | "Out of Tolerance";

export type SheetArchetype =
  | "Dimensional"
  | "Electrical / Multifunction"
  | "Pressure / Pneumatic"
  | "Mechanical / Torque"
  | "RF & Microwave"
  | "Temperature / RTD"
  | "Generic Custom";

export type ContactRole =
  | "Quality Manager"
  | "Site Coordinator"
  | "Billing & PO"
  | "Lead Metrologist"
  | "Receiving / Logistics";

export interface OrgLocation {
  id: string;
  label: string;
  address: string;
  cityStateZip: string;
  isPrimary?: boolean;
}

export interface OrgContact {
  id: string;
  name: string;
  role: ContactRole | string;
  email: string;
  phone?: string;
  locationId: string;
}

export interface Organization {
  id: string;
  kind: OrgKind;
  name: string;
  accountCode: string;
  accreditationOrTerms: string;
  locations: OrgLocation[];
  contacts: OrgContact[];
}

export type Contractor = Organization;

export interface AssetDocument {
  id: string;
  name: string;
  docType: "Manual" | "Datasheet" | "Previous Cert" | "SOP";
  addedAt: string;
}

export interface CalibrationAsset {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  serial: string;
  department: string;
  toolOwner: string;
  location: string;
  locationId?: string;
  ownerCustomerId?: string;
  typeId: string;
  subtypeId: string;
  calibrationProvider?: "Internal" | "External";
  calibrationLevel?: string;
  assignedContractorId?: string;
  externalDueDate?: string;
  estimatedCost?: number;
  actualCost?: number;
  documents?: AssetDocument[];
  lastCal: string;
  dueDate: string;
  intervalMonths: number;
  status: ToleranceStatus;
  uncertainty: string;
  technician: string;
}

export interface EquipmentSubtype {
  id: string;
  name: string;
  defaultIntervalMonths: number;
}

export interface EquipmentType {
  id: string;
  name: string;
  subtypes: EquipmentSubtype[];
}

export interface TemplateRow {
  id: string;
  rowKind: "datapoint" | "label";
  parameter: string;
  inputNominal: number;
  inputUnit: string;
  outputNominal: number;
  outputUnit: string;
  outputFormula?: string;
  fullScale?: number;
  toleranceSpec: string;
  instructions?: string;
}

export type SheetRow = TemplateRow;

export interface SheetSection {
  id: string;
  functionName: string;
  rows: TemplateRow[];
}

export interface CalibrationSheetTemplate {
  id: string;
  name: string;
  archetype: SheetArchetype;
  make: string;
  model: string;
  revision: number;
  typeId: string;
  subtypeId: string;
  procedureRef: string;
  recommendedStandard?: string;
  updatedAt?: string;
  sections: SheetSection[];
}

export interface TestPoint {
  id: string;
  sectionName: string;
  rowKind: "datapoint" | "label";
  parameter: string;
  nominal: number;
  unit: string;
  tolerancePlusMinus: number;
  toleranceSpec: string;
  referenceAssetId?: string;
  asFound: string;
  asLeft: string;
  expandedUncertainty: number;
  userUncertainty?: string;
  instructions?: string;
}

export interface CalibrationRecord {
  recordId: string;
  certNumber: string;
  assetId: string;
  assetName: string;
  assetModel: string;
  serial: string;
  date: string;
  technician: string;
  standardUsed: string;
  standardCert: string;
  tempC: number;
  humidityPct: number;
  durationSeconds?: number;
  overallStatus: "Pass" | "Adjusted & Pass" | "Fail";
  testPoints: TestPoint[];
}

export interface AuditChange {
  field: string;
  oldValue: string;
  newValue: string;
}

export interface AuditRevision {
  id: string;
  timestamp: string;
  actor: string;
  entityType:
    | "Contractor"
    | "Organization"
    | "Taxonomy"
    | "Asset"
    | "Sheet Template"
    | "Calibration Record"
    | "Communication";
  entityId: string;
  entityName: string;
  action: "Created" | "Updated" | "Certified";
  revisionNumber: number;
  changes: AuditChange[];
}

export interface CommunicationEntry {
  id: string;
  timestamp: string;
  author: string;
  channel: "Email" | "Phone" | "Portal" | "Bench Note";
  contractorId?: string;
  relatedAssetId?: string;
  summary: string;
}

export const INITIAL_ORGANIZATIONS: Organization[] = [
  {
    id: "ORG-CUST-10",
    kind: "Customer",
    name: "Horizon Precision Aerospace",
    accountCode: "CUST-101",
    accreditationOrTerms: "AS9100D / ISO 9001 • NET-30",
    locations: [
      {
        id: "LOC-101",
        label: "Primary Headquarters",
        address: "420 Aero Way, Bldg B",
        cityStateZip: "Wichita, KS 67202",
        isPrimary: true,
      },
    ],
    contacts: [
      {
        id: "CON-101",
        name: "Dana Vance",
        role: "Quality Manager",
        email: "dvance@horizon-aero.example",
        phone: "316-555-0142",
        locationId: "LOC-101",
      },
    ],
  },
  {
    id: "ORG-CONT-20",
    kind: "Contractor",
    name: "Apex Metrology Sub-Lab",
    accountCode: "SUB-204",
    accreditationOrTerms: "A2LA Cert #4910.01 • NET-15",
    locations: [
      {
        id: "LOC-201",
        label: "Standards Bay 1",
        address: "890 Calibration Pkwy",
        cityStateZip: "Kansas City, MO 64106",
        isPrimary: true,
      },
    ],
    contacts: [
      {
        id: "CON-201",
        name: "Samir Patel",
        role: "Lead Metrologist",
        email: "spatel@apexmetrology.example",
        phone: "816-555-0198",
        locationId: "LOC-201",
      },
    ],
  },
];

export const INITIAL_TAXONOMY: EquipmentType[] = [
  {
    id: "type-electrical",
    name: "Electrical & RF",
    subtypes: [
      { id: "sub-dmm", name: "Digital Multimeter", defaultIntervalMonths: 12 },
      { id: "sub-osc", name: "Oscilloscope", defaultIntervalMonths: 12 },
    ],
  },
  {
    id: "type-dimensional",
    name: "Dimensional & Pressure",
    subtypes: [
      { id: "sub-pressure", name: "Digital Pressure Gauge", defaultIntervalMonths: 6 },
    ],
  },
];

export const INITIAL_SHEET_TEMPLATES: CalibrationSheetTemplate[] = [
  {
    id: "tpl-3458a",
    name: "8.5-Digit DMM DCV & DCI Verification",
    archetype: "Electrical / Multifunction",
    make: "Keysight",
    model: "3458A",
    revision: 1,
    typeId: "type-electrical",
    subtypeId: "sub-dmm",
    procedureRef: "PROC-ELEC-008",
    recommendedStandard: "Fluke 5730A",
    sections: [
      {
        id: "sec-dcv",
        functionName: "DC Voltage",
        rows: [
          {
            id: "row-dcv-10",
            rowKind: "datapoint",
            parameter: "10 V DC",
            inputNominal: 10,
            inputUnit: "V",
            outputNominal: 10,
            outputUnit: "V",
            outputFormula: "",
            fullScale: 10,
            toleranceSpec: "±0.0005 V",
            instructions: "Allow 10s settling after range change.",
          },
        ],
      },
    ],
  },
];

export const INITIAL_ASSETS: CalibrationAsset[] = [
  {
    id: "CAL-1001",
    name: "8.5-Digit System Multimeter",
    manufacturer: "Keysight",
    model: "3458A",
    serial: "MY59011284",
    department: "Electrical Standards",
    toolOwner: "A. Mercer",
    location: "Bay A-02",
    locationId: "LOC-101",
    ownerCustomerId: "ORG-CUST-10",
    typeId: "type-electrical",
    subtypeId: "sub-dmm",
    calibrationProvider: "Internal",
    calibrationLevel: "Accredited (Uncertainty Req.)",
    documents: [],
    lastCal: "2026-06-15",
    dueDate: "2027-06-15",
    intervalMonths: 12,
    status: "In Tolerance",
    uncertainty: "±1.2 ppm",
    technician: "A. Mercer",
  },
  {
    id: "CAL-1002",
    name: "Digital Pressure Calibrator",
    manufacturer: "Fluke",
    model: "729",
    serial: "FC882104",
    department: "Pressure & Flow",
    toolOwner: "K. Chen",
    location: "Bay C-01",
    locationId: "LOC-101",
    ownerCustomerId: "ORG-CUST-10",
    typeId: "type-dimensional",
    subtypeId: "sub-pressure",
    calibrationProvider: "External",
    assignedContractorId: "ORG-CONT-20",
    estimatedCost: 450,
    actualCost: 425,
    documents: [],
    lastCal: "2026-01-10",
    dueDate: "2026-12-28",
    intervalMonths: 6,
    status: "Due Soon",
    uncertainty: "±0.025% FS",
    technician: "K. Chen",
  },
];

export const INITIAL_RECORDS: CalibrationRecord[] = [
  {
    recordId: "REC-2026-1001",
    certNumber: "ISO17025-2026-1001",
    assetId: "CAL-1001",
    assetName: "8.5-Digit System Multimeter",
    assetModel: "Keysight 3458A",
    serial: "MY59011284",
    date: "2026-06-15",
    technician: "A. Mercer",
    standardUsed: "CAL-1001 (Keysight 3458A)",
    standardCert: "NIST-88421-A",
    tempC: 23.02,
    humidityPct: 44.6,
    overallStatus: "Pass",
    testPoints: [
      {
        id: "tp-1",
        sectionName: "DC Voltage",
        rowKind: "datapoint",
        parameter: "10 V DC",
        nominal: 10,
        unit: "V",
        tolerancePlusMinus: 0.0005,
        toleranceSpec: "±0.0005 V",
        asFound: "10.00002",
        asLeft: "10.00002",
        expandedUncertainty: 0.00005,
      },
    ],
  },
];

export const INITIAL_AUDIT_LOG: AuditRevision[] = [
  {
    id: "AUD-1001",
    timestamp: "2026-06-15 09:30:00",
    actor: "A. Mercer",
    entityType: "Calibration Record",
    entityId: "REC-2026-1001",
    entityName: "CAL-1001 8.5-Digit System Multimeter",
    action: "Certified",
    revisionNumber: 1,
    changes: [
      {
        field: "Certificate & Status",
        oldValue: "In Progress",
        newValue: "ISO17025-2026-1001 (Pass)",
      },
    ],
  },
];