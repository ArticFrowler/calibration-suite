import React, { Component, ErrorInfo, ReactNode, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Activity,
  Award,
  Building2,
  FileSpreadsheet,
  Gauge,
  History,
  LayoutDashboard,
  Minus,
  Plus,
  Search,
  Settings,
  Square,
  X,
  SlidersHorizontal,
} from "lucide-react";
import {
  AuditRevision,
  CalibrationAsset,
  CalibrationRecord,
  CalibrationSheetTemplate,
  EquipmentType,
  INITIAL_ASSETS,
  INITIAL_AUDIT_LOG,
  INITIAL_ORGANIZATIONS,
  INITIAL_RECORDS,
  INITIAL_SHEET_TEMPLATES,
  INITIAL_TAXONOMY,
  Organization,
} from "./types/metrology";
import { AssetDrawer } from "./components/AssetDrawer";
import { NewCalibrationModal } from "./components/NewCalibrationModal";
import { NewAssetModal } from "./components/NewAssetModal";
import { OverviewPage } from "./pages/OverviewPage";
import { AssetsPage } from "./pages/AssetsPage";
import { OrganizationsPage } from "./pages/OrganizationsPage";
import { SheetTemplatesPage } from "./pages/SheetTemplatesPage";
import { CalRecordsPage } from "./pages/CalRecordsPage";
import { CertificatesPage } from "./pages/CertificatesPage";
import { AuditHistoryPage } from "./pages/AuditHistoryPage";
import { SettingsPage } from "./pages/SettingsPage";

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("App render crash:", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen bg-zinc-950 text-zinc-100 p-8 font-mono text-xs overflow-auto">
          <h1 className="text-base font-bold text-rose-400 mb-2">
            Render Error Caught
          </h1>
          <p className="text-zinc-200 mb-4">{this.state.error.message}</p>
          <pre className="p-4 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 whitespace-pre-wrap">
            {this.state.error.stack}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

type NavTab =
  | "dashboard"
  | "organizations"
  | "assets"
  | "templates"
  | "records"
  | "certificates"
  | "audit"
  | "settings";

const TAB_SUBTITLES: Record<NavTab, string> = {
  dashboard: "Real-time lab compliance, environmental telemetry, and priority calibration queue.",
  organizations: "Manage external calibration contractors and inspect the assets assigned to them.",
  assets: "Inspect instruments, attached manuals, internal/external calibration routing, and ownership.",
  templates: "Deterministic calibration sheet creator organized by Type, Subtype, Make, and Model.",
  records: "Select a unit to inspect historical calibration instances and load them into certificates.",
  certificates: "Live Typst certificate renderer for accredited PDF export and digital sign-off.",
  audit: "Immutable ISO 17025 revision tracking and field-level diff history across all entities.",
  settings: "Configure accreditation metadata, guardband decision rules, and Rust SQLx bindings.",
};

function runWindowAction(action: "minimize" | "toggleMaximize" | "close") {
  try {
    const win = getCurrentWindow();
    void win[action]();
  } catch (err) {
    console.warn(`Tauri window ${action} unavailable:`, err);
  }
}

function CalibraLabApp() {
  const [activeTab, setActiveTab] = useState<NavTab>("dashboard");
  const [searchQuery, setSearchQuery] = useState("");
  const [organizations, setOrganizations] = useState<Organization[]>(
    INITIAL_ORGANIZATIONS ?? []
  );
  const [taxonomy, setTaxonomy] = useState<EquipmentType[]>(INITIAL_TAXONOMY ?? []);
  const [templates, setTemplates] = useState<CalibrationSheetTemplate[]>(
    INITIAL_SHEET_TEMPLATES ?? []
  );
  const [assets, setAssets] = useState<CalibrationAsset[]>(INITIAL_ASSETS ?? []);
  const [records, setRecords] = useState<CalibrationRecord[]>(INITIAL_RECORDS ?? []);
  const [auditLog, setAuditLog] = useState<AuditRevision[]>(INITIAL_AUDIT_LOG ?? []);

  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [isWorksheetOpen, setIsWorksheetOpen] = useState(false);
  const [isNewAssetOpen, setIsNewAssetOpen] = useState(false);
  const [triggerCreateOrg, setTriggerCreateOrg] = useState(false);
  const [triggerCreateTemplate, setTriggerCreateTemplate] = useState(false);
  const [worksheetAssetId, setWorksheetAssetId] = useState<string | undefined>(undefined);
  const [selectedCertNumber, setSelectedCertNumber] = useState<string | null>(null);
  const [sessionOperatorName, setSessionOperatorName] = useState<string>("");

  const appendAudit = (
    entry: Omit<AuditRevision, "id" | "timestamp" | "actor">,
    actor = "A. Mercer"
  ) => {
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    setAuditLog((prev) => [
      {
        id: `AUD-${Math.floor(1000 + Math.random() * 9000)}`,
        timestamp: now,
        actor,
        ...entry,
      },
      ...prev,
    ]);
  };

  const selectedAsset = assets.find((a) => a.id === selectedAssetId) || null;

  const navItems: { id: NavTab; label: string; icon: React.ReactNode }[] = [
    { id: "dashboard", label: "Overview", icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: "organizations", label: "Contractors", icon: <Building2 className="w-4 h-4" /> },
    { id: "assets", label: "Asset Inventory", icon: <Gauge className="w-4 h-4" /> },
    { id: "templates", label: "Sheet Templates", icon: <FileSpreadsheet className="w-4 h-4" /> },
    { id: "records", label: "Cal Records", icon: <Activity className="w-4 h-4" /> },
    { id: "certificates", label: "Certificates", icon: <Award className="w-4 h-4" /> },
    { id: "audit", label: "Audit History", icon: <History className="w-4 h-4" /> },
    { id: "settings", label: "Lab Settings", icon: <Settings className="w-4 h-4" /> },
  ];

  const renderPrimaryAction = () => {
    if (activeTab === "audit" || activeTab === "settings") {
      return null;
    }

    const actionConfig: Record<
      Exclude<NavTab, "audit" | "settings">,
      { label: string; onClick: () => void }
    > = {
      dashboard: {
        label: "New Calibration",
        onClick: () => {
          setWorksheetAssetId(undefined);
          setIsWorksheetOpen(true);
        },
      },
      organizations: {
        label: "Add Contractor",
        onClick: () => setTriggerCreateOrg(true),
      },
      assets: {
        label: "Add Asset",
        onClick: () => setIsNewAssetOpen(true),
      },
      templates: {
        label: "New Sheet Template",
        onClick: () => setTriggerCreateTemplate(true),
      },
      records: {
        label: "Log Calibration",
        onClick: () => {
          setWorksheetAssetId(undefined);
          setIsWorksheetOpen(true);
        },
      },
      certificates: {
        label: "Issue Certificate",
        onClick: () => {
          setWorksheetAssetId(undefined);
          setIsWorksheetOpen(true);
        },
      },
    };

    const current = actionConfig[activeTab];
    return (
      <motion.button
        whileTap={{ scale: 0.97 }}
        onClick={current.onClick}
        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" /> {current.label}
      </motion.button>
    );
  };

  const handleSaveAsset = (newAsset: CalibrationAsset) => {
    setAssets((prev) => [newAsset, ...prev]);
    appendAudit({
      entityType: "Asset",
      entityId: newAsset.id,
      entityName: `${newAsset.name} (${newAsset.manufacturer} ${newAsset.model})`,
      action: "Created",
      revisionNumber: 1,
      changes: [
        {
          field: "Registration & Custody",
          oldValue: "—",
          newValue:
            newAsset.calibrationProvider === "External"
              ? `External Contractor (Est. $${newAsset.estimatedCost ?? 0}, Due ${newAsset.externalDueDate})`
              : "Internal Calibration Lab",
        },
      ],
    });
  };

  const handleSaveOrganization = (org: Organization, isNew: boolean) => {
    setOrganizations((prev) =>
      isNew ? [...prev, org] : prev.map((existing) => (existing.id === org.id ? org : existing))
    );
    appendAudit({
      entityType: "Contractor",
      entityId: org.id,
      entityName: org.name,
      action: isNew ? "Created" : "Updated",
      revisionNumber: isNew ? 1 : 2,
      changes: [
        {
          field: `${org.kind} Profile`,
          oldValue: isNew ? "—" : "Previous Revision",
          newValue: `${org.locations.length} sites, ${org.contacts.length} role contacts`,
        },
      ],
    });
  };

  const handleSaveTaxonomy = (updated: EquipmentType[], summary: string) => {
    setTaxonomy(updated);
    appendAudit({
      entityType: "Sheet Template",
      entityId: "TAX-MASTER",
      entityName: "Equipment Type & Subtype Tree",
      action: "Updated",
      revisionNumber: auditLog.length + 1,
      changes: [{ field: "Taxonomy Structure", oldValue: "Previous Tree", newValue: summary }],
    });
  };

  const handleSaveTemplate = (tpl: CalibrationSheetTemplate, isNew: boolean) => {
    setTemplates((prev) =>
      isNew ? [...prev, tpl] : prev.map((t) => (t.id === tpl.id ? tpl : t))
    );
    const pointCount = tpl.sections.reduce(
      (acc, s) => acc + s.rows.filter((r) => r.rowKind === "datapoint").length,
      0
    );
    appendAudit({
      entityType: "Sheet Template",
      entityId: tpl.id,
      entityName: tpl.name,
      action: isNew ? "Created" : "Updated",
      revisionNumber: tpl.revision,
      changes: [
        {
          field: `${tpl.archetype} (${tpl.make} ${tpl.model})`,
          oldValue: isNew ? "—" : `Rev ${tpl.revision - 1}`,
          newValue: `${tpl.procedureRef} (${tpl.sections.length} sections, ${pointCount} points)`,
        },
      ],
    });
  };

  const handleAssignContractor = (assetId: string, contractorId: string | undefined) => {
    const asset = assets.find((a) => a.id === assetId);
    const oldContractor = organizations.find((o) => o.id === asset?.assignedContractorId)?.name;
    const newContractor = organizations.find((o) => o.id === contractorId)?.name;

    setAssets((prev) =>
      prev.map((a) =>
        a.id === assetId
          ? {
              ...a,
              calibrationProvider: contractorId ? "External" : "Internal",
              assignedContractorId: contractorId,
            }
          : a
      )
    );

    if (asset) {
      appendAudit({
        entityType: "Asset",
        entityId: asset.id,
        entityName: `${asset.name} (${asset.model})`,
        action: "Updated",
        revisionNumber: 2,
        changes: [
          {
            field: "Assigned Contractor",
            oldValue: oldContractor || "In-House Lab",
            newValue: newContractor || "In-House Lab",
          },
        ],
      });
    }
  };

  const handleSaveRecord = (
    newRecord: CalibrationRecord,
    updatedStatus: "In Tolerance" | "Out of Tolerance",
    bulkEditSummary?: {
      editedCount: number;
      technician: string;
      startTime: string;
      endTime: string;
      durationSec: number;
    }
  ) => {
    setRecords((prev) => [newRecord, ...prev]);
    setAssets((prev) =>
      prev.map((a) =>
        a.id === newRecord.assetId
          ? {
              ...a,
              lastCal: newRecord.date,
              status: updatedStatus,
              technician: newRecord.technician,
            }
          : a
      )
    );
    appendAudit(
      {
        entityType: "Calibration Record",
        entityId: newRecord.recordId,
        entityName: `${newRecord.assetId} ${newRecord.assetName}`,
        action: "Certified",
        revisionNumber: 1,
        changes: [
          {
            field: "Certificate & Status",
            oldValue: "In Progress",
            newValue: `${newRecord.certNumber} (${newRecord.overallStatus})`,
          },
          ...(bulkEditSummary
            ? [
                {
                  field: "Bulk Data Edits & Duration",
                  oldValue: `Started ${bulkEditSummary.startTime}`,
                  newValue: `${bulkEditSummary.editedCount} row(s) edited by ${bulkEditSummary.technician} between ${bulkEditSummary.startTime} and ${bulkEditSummary.endTime} (${bulkEditSummary.durationSec}s total)`,
                },
              ]
            : []),
        ],
      },
      newRecord.technician || "A. Mercer"
    );
    setSelectedCertNumber(newRecord.certNumber);
    setActiveTab("certificates");
  };

  return (
    <div className="flex flex-col h-screen w-screen bg-zinc-950 text-zinc-100 select-none overflow-hidden border border-zinc-800/80">
      <header
        data-tauri-drag-region
        className="h-11 flex items-center justify-between px-4 bg-zinc-950/90 border-b border-zinc-800/80 shrink-0"
      >
        <div className="flex items-center gap-2.5 pointer-events-none">
          <div className="w-5 h-5 rounded-md bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center">
            <SlidersHorizontal className="w-3 h-3 text-indigo-400" />
          </div>
          <span className="text-xs font-semibold tracking-wide text-zinc-200">
            CALIBRALAB <span className="text-zinc-500 font-normal">ISO/IEC 17025 Suite</span>
          </span>
        </div>

        <div className="relative w-72">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Filter asset ID, model, serial..."
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (e.target.value && activeTab !== "assets") {
                setActiveTab("assets");
              }
            }}
            className="w-full h-7 pl-8 pr-3 text-xs bg-zinc-900/90 border border-zinc-800 rounded-md text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/60"
          />
        </div>

        <div className="flex items-center gap-2">
          <div className="h-4 w-px bg-zinc-800 mx-1" />
          <button
            onClick={() => runWindowAction("minimize")}
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runWindowAction("toggleMaximize")}
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            onClick={() => runWindowAction("close")}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-rose-500/80"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden relative">
        <aside className="w-56 bg-zinc-900/40 border-r border-zinc-800/80 p-3 flex flex-col justify-between shrink-0">
          <nav className="space-y-1">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`relative w-full flex items-center gap-3 px-3 py-2 text-xs font-medium rounded-lg cursor-pointer ${
                    isActive ? "text-white" : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {isActive && (
                    <motion.div
                      layoutId="active-nav-pill"
                      transition={{ type: "spring", stiffness: 380, damping: 32 }}
                      className="absolute inset-0 bg-zinc-800/90 border border-zinc-700/60 rounded-lg"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-3">
                    {item.icon}
                    {item.label}
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="p-3 rounded-xl bg-zinc-900/80 border border-zinc-800/80 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>Audit Revisions</span>
              <span className="text-indigo-400 font-mono">{auditLog.length} logged</span>
            </div>
            <p className="text-[11px] text-zinc-500">ISO/IEC 17025 §7.5 active.</p>
          </div>
        </aside>

        <main className="flex-1 overflow-y-auto p-6 bg-zinc-950">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.16 }}
              className="max-w-6xl mx-auto space-y-6"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-xl font-semibold text-zinc-100">
                    {navItems.find((i) => i.id === activeTab)?.label}
                  </h1>
                  <p className="text-xs text-zinc-400 mt-0.5">{TAB_SUBTITLES[activeTab]}</p>
                </div>
                {renderPrimaryAction()}
              </div>

              {activeTab === "dashboard" && (
                <OverviewPage
                  assets={assets}
                  records={records}
                  onSelectAsset={(a) => setSelectedAssetId(a.id)}
                  onStartCalibration={(id) => {
                    setWorksheetAssetId(id);
                    setIsWorksheetOpen(true);
                  }}
                />
              )}

              {activeTab === "organizations" && (
                <OrganizationsPage
                  organizations={organizations}
                  assets={assets}
                  onSaveOrganization={handleSaveOrganization}
                  onSelectAsset={(a) => setSelectedAssetId(a.id)}
                  externalCreateTrigger={triggerCreateOrg}
                  onConsumeCreateTrigger={() => setTriggerCreateOrg(false)}
                />
              )}

              {activeTab === "assets" && (
                <AssetsPage
                  assets={assets}
                  onSelectAsset={(a) => setSelectedAssetId(a.id)}
                />
              )}

              {activeTab === "templates" && (
                <SheetTemplatesPage
                  taxonomy={taxonomy}
                  templates={templates}
                  onSaveTaxonomy={handleSaveTaxonomy}
                  onSaveTemplate={handleSaveTemplate}
                  externalCreateTrigger={triggerCreateTemplate}
                  onConsumeCreateTrigger={() => setTriggerCreateTemplate(false)}
                />
              )}

              {activeTab === "records" && (
                <CalRecordsPage
                  assets={assets}
                  records={records}
                  taxonomy={taxonomy}
                  contractors={organizations}
                  onOpenCertificate={(certNum) => {
                    setSelectedCertNumber(certNum);
                    setActiveTab("certificates");
                  }}
                />
              )}

              {activeTab === "certificates" && (
                <CertificatesPage
                  records={records}
                  selectedCertNumber={selectedCertNumber}
                />
              )}

              {activeTab === "audit" && <AuditHistoryPage auditLog={auditLog} />}

              {activeTab === "settings" && <SettingsPage />}
            </motion.div>
          </AnimatePresence>
        </main>

        <AssetDrawer
          asset={selectedAsset}
          organizations={organizations}
          taxonomy={taxonomy}
          onClose={() => setSelectedAssetId(null)}
          onStartCalibration={(id) => {
            setWorksheetAssetId(id);
            setIsWorksheetOpen(true);
          }}
          onViewCertificate={(assetId) => {
            const match = records.find((r) => r.assetId === assetId);
            if (match) setSelectedCertNumber(match.certNumber);
            setActiveTab("certificates");
          }}
          onAssignContractor={handleAssignContractor}
        />

        <NewAssetModal
          isOpen={isNewAssetOpen}
          organizations={organizations}
          taxonomy={taxonomy}
          onClose={() => setIsNewAssetOpen(false)}
          onSaveAsset={handleSaveAsset}
        />

        <NewCalibrationModal
          isOpen={isWorksheetOpen}
          assets={assets}
          templates={templates}
          preselectedAssetId={worksheetAssetId}
          sessionOperatorName={sessionOperatorName}
          onChangeSessionOperatorName={setSessionOperatorName}
          onClose={() => setIsWorksheetOpen(false)}
          onSaveRecord={handleSaveRecord}
        />
      </div>
    </div>
  );
}

export function App() {
  return (
    <AppErrorBoundary>
      <CalibraLabApp />
    </AppErrorBoundary>
  );
}

export default App;