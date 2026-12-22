import { SignIn } from "./components/SignIn";
import { getSaveStatus, subscribeSaveStatus } from "./data/persist";
import { PERMISSIONS, can, canOpenTab, roleOf, scopeSummary } from "./data/permissions";
import type { Permission } from "./types/metrology";
import React, { Component, ErrorInfo, ReactNode, Suspense, lazy, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { motion, AnimatePresence } from "motion/react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft,
  Building2,
  CalendarDays,
  ClipboardCheck,
  ShoppingCart,
  FileBarChart,
  Plug,
  Sigma,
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
import { AssetView, AuditRevision, SendOut } from "./types/metrology";
import { AssetDetailPage } from "./pages/AssetDetailPage";
import { AssetFormModal } from "./components/AssetFormModal";
import { LifecycleModal } from "./components/LifecycleModal";
import { AssetsPage } from "./pages/AssetsPage";
import { OrganizationsPage } from "./pages/OrganizationsPage";
import type { AuditFocus } from "./pages/AuditHistoryPage";
import { WindowResizeHandles } from "./components/WindowResizeHandles";
import * as api from "./data/api";
import { getState } from "./data/store";
import { useAssetViews, useCurrentUser, useDb, useToday } from "./data/hooks";
import { tablesNeedingAttention } from "./data/views";
import { notify, withToast } from "./utils/notify";
import { applyAppearance, effectiveTheme } from "./utils/theme";
import { ConfirmProvider, useConfirm } from "./components/ui/Confirm";
import { NotificationsBell } from "./components/NotificationsBell";
import { AlertsWatcher } from "./components/AlertsWatcher";
import { OverviewPage, AssetsPreset } from "./pages/OverviewPage";
import type { PurchasingFilter } from "./pages/PurchasingPage";
import { PoTarget, PurchaseOrderModal } from "./components/PurchaseOrderModal";
import { InvoiceModal, InvoiceTarget } from "./components/InvoiceModal";
import { ReplaceAssetModal } from "./components/ReplaceAssetModal";
import { NeedsReviewPage } from "./pages/NeedsReviewPage";
import { WorkOrderModal, WorkOrderTarget } from "./components/WorkOrderModal";
import { PlanModal } from "./components/PlanModal";
import { openReviewCount } from "./data/reviews";
import { toast } from "sonner";
import { Toaster } from "sonner";
import { SendOutModal } from "./components/SendOutModal";
import type { DesignerMode } from "./components/SheetDesignerModal";
import { ReceiveModal } from "./components/ReceiveModal";

// Screens opened less often load on first use, so the app starts faster.
const NewCalibrationModal = lazy(() => import("./components/NewCalibrationModal").then((m) => ({ default: m.NewCalibrationModal })));
const SheetTemplatesPage = lazy(() => import("./pages/SheetTemplatesPage").then((m) => ({ default: m.SheetTemplatesPage })));
const AuditHistoryPage = lazy(() => import("./pages/AuditHistoryPage").then((m) => ({ default: m.AuditHistoryPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const PurchasingPage = lazy(() => import("./pages/PurchasingPage").then((m) => ({ default: m.PurchasingPage })));
const ReportsPage = lazy(() => import("./pages/ReportsPage").then((m) => ({ default: m.ReportsPage })));
const ConnectionsPage = lazy(() => import("./pages/ConnectionsPage").then((m) => ({ default: m.ConnectionsPage })));
const UncertaintyTablesPage = lazy(() => import("./pages/UncertaintyTablesPage").then((m) => ({ default: m.UncertaintyTablesPage })));
const CalendarPage = lazy(() => import("./pages/CalendarPage").then((m) => ({ default: m.CalendarPage })));
const SheetDesignerModal = lazy(() => import("./components/SheetDesignerModal").then((m) => ({ default: m.SheetDesignerModal })));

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
  | "review"
  | "assets"
  | "organizations"
  | "templates"
  | "uncertainty"
  | "audit"
  | "calendar"
  | "purchasing"
  | "reports"
  | "connections"
  | "settings";

const TAB_SUBTITLES: Record<NavTab, string> = {
  dashboard: "What's due, overdue and out of tolerance, and recent calibrations.",
  review: "Calibrations waiting for someone to look at them: flagged readings, items found out of tolerance, and work done with a standard that later failed.",
  organizations: "Outside contractors, what they calibrate for you, and the suppliers you buy from.",
  assets: "Every gauge and instrument: status, due date, owner, location and documents.",
  uncertainty: "Each reference standard's uncertainty table (CPU), and which ones need attention.",
  calendar: "Due dates, planned work orders and suggested calibration days.",
  purchasing: "Purchase orders and invoices, linked to assets and send-outs.",
  reports: "In-house savings, gauges calibrated, overdue and coming due, out-of-tolerance finds and spend. Print or save as CSV.",
  templates: "Calibration sheets organized by discipline, sub-discipline, make and model.",
  connections: "Other databases (GAGEtrak, your company's SQL server) and the feeds that move gauges and calibration results between them and this app.",
  audit: "Every change in the app: what changed, who changed it and when.",
  settings: "How the app looks and behaves, reminders and notifications, your company details, and the lists and users everything else picks from.",
};

async function runWindowAction(action: "minimize" | "toggleMaximize" | "close") {
  try {
    // getCurrentWindow() throws outside Tauri; the action's promise can reject (e.g. missing permission).
    // Awaiting inside try catches both.
    await getCurrentWindow()[action]();
  } catch (err) {
    console.warn(`Tauri window ${action} unavailable:`, err);
  }
}

/** Where the app is: a tab, optionally an asset's detail page with one certificate open (C8). */
interface Loc {
  tab: NavTab;
  assetId: string | null;
  recordId?: string;
}

function CalibraLabApp() {
  // Opens on the tab chosen in Settings › Appearance.
  const [activeTab, setTabRaw] = useState<NavTab>(() => getState().settings.landingTab);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [openRecordId, setOpenRecordId] = useState<string | undefined>(undefined);
  // Back goes to the previous place: a tab, an asset, or an open certificate.
  const [backStack, setBackStack] = useState<Loc[]>([]);
  const [tablesAttentionOnly, setTablesAttentionOnly] = useState(false);
  const [tablesKey, setTablesKey] = useState(0);
  const go = (to: Loc) => {
    if (to.tab === activeTab && to.assetId === selectedAssetId && to.recordId === openRecordId) return;
    setBackStack((s) => [...s.slice(-40), { tab: activeTab, assetId: selectedAssetId, recordId: openRecordId }]);
    setTabRaw(to.tab);
    setSelectedAssetId(to.assetId);
    setOpenRecordId(to.recordId);
  };
  const back = () => {
    const prev = backStack[backStack.length - 1];
    if (!prev) return go({ tab: activeTab, assetId: null });
    setBackStack((s) => s.slice(0, -1));
    setTabRaw(prev.tab);
    setSelectedAssetId(prev.assetId);
    setOpenRecordId(prev.recordId);
  };
  /** Switching tabs closes an open asset page (and can be undone with Back). */
  const setActiveTab = (tab: NavTab) => go({ tab, assetId: null });
  const openAsset = (assetId: string, recordId?: string) => go({ tab: activeTab, assetId, recordId });
  const [searchQuery, setSearchQuery] = useState("");
  // Filters the Overview cards open the Assets tab with; the key remounts the page to apply them.
  const [assetsPreset, setAssetsPreset] = useState<AssetsPreset | undefined>(undefined);
  const [assetsPageKey, setAssetsPageKey] = useState(0);
  // Contractor the Contractors tab opens on (bell alerts, drawer links); the key remounts it.
  const [contractorFocus, setContractorFocus] = useState<string | undefined>(undefined);
  const [contractorsKey, setContractorsKey] = useState(0);
  // Send-out and receive dialogs opened from the drawer and Overview (D2 chain 2).
  const [sendOutReq, setSendOutReq] = useState<{ assetIds: string[]; contractorId?: string; key: number } | null>(null);
  const [receiveReq, setReceiveReq] = useState<{ so: SendOut; assetId: string } | null>(null);
  /** Says so (instead of opening a form that can't be saved) when the role doesn't allow it. */
  const allowed = (perm: Permission) => {
    if (can(getState(), perm)) return true;
    notify.error(`Your role doesn't allow this. It needs "${PERMISSIONS.find((p) => p.id === perm)?.label.toLowerCase()}" permission.`);
    return false;
  };
  const openSendOut = (assetId: string, contractorId?: string) => {
    if (!allowed("sendouts")) return;
    setSendOutReq({ assetIds: [assetId], contractorId, key: Date.now() });
  };
  const openSendOutMany = (assetIds: string[], contractorId?: string) => allowed("sendouts") && setSendOutReq({ assetIds, contractorId, key: Date.now() });
  // Purchasing (Part F): PO and invoice popups, the page's starting filter, Replace, and making an
  // asset from a received PO line.
  const [poTarget, setPoTarget] = useState<(PoTarget & { key: number }) | null>(null);
  const [invTarget, setInvTarget] = useState<(InvoiceTarget & { key: number }) | null>(null);
  const openPo = (id: string) => setPoTarget({ kind: "existing", id, key: Date.now() });
  const openInvoice = (id: string) => setInvTarget({ kind: "existing", id, key: Date.now() });
  const [purchasingFilter, setPurchasingFilter] = useState<PurchasingFilter | undefined>(undefined);
  const [purchasingKey, setPurchasingKey] = useState(0);
  const showPurchasing = (f?: PurchasingFilter) => {
    setPurchasingFilter(f);
    setPurchasingKey((k) => k + 1);
    setActiveTab("purchasing");
  };
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [assetFromLine, setAssetFromLine] = useState<{ poId: string; lineId: string; key: number } | null>(null);
  // Work order popup (H3) and the plan popup (H4).
  const [woTarget, setWoTarget] = useState<(WorkOrderTarget & { key: number; onCreated?: () => void }) | null>(null);
  const openWorkOrder = (id: string) => setWoTarget({ kind: "existing", id, key: Date.now() });
  const newWorkOrder = (date: string, assetIds: string[], onCreated?: () => void) => allowed("workorders") && setWoTarget({ kind: "new", date, assetIds, key: Date.now(), onCreated });
  const [planOpen, setPlanOpen] = useState(false);
  // Sheet Designer opened from outside the Sheet Templates tab (asset drawer, the run).
  const [designerMode, setDesignerMode] = useState<DesignerMode | null>(null);
  const [designerKey, setDesignerKey] = useState(0);
  const makeSheetFor = (a: AssetView) => {
    setDesignerKey((k) => k + 1);
    setDesignerMode({ kind: "new", typeId: a.typeId, subtypeId: a.subtypeId, make: a.manufacturer, model: a.model, departmentId: a.departmentId });
  };
  // Sheet the Sheet Templates tab opens on; the key remounts it.
  const [sheetFocus, setSheetFocus] = useState<string | undefined>(undefined);
  const [sheetsKey, setSheetsKey] = useState(0);
  const showSheet = (id: string) => {
    setSheetFocus(id);
    setSheetsKey((k) => k + 1);
    setActiveTab("templates");
  };
  const showContractor = (id: string) => {
    setContractorFocus(id);
    setContractorsKey((k) => k + 1);
    setActiveTab("organizations");
  };
  // Audit page: optional one-item history to open on; the key remounts it.
  const [auditFocus, setAuditFocus] = useState<AuditFocus | undefined>(undefined);
  const [auditKey, setAuditKey] = useState(0);
  const showAudit = (focus?: AuditFocus) => {
    setAuditFocus(focus);
    setAuditKey((k) => k + 1);
    setActiveTab("audit");
  };
  const [tableFocus, setTableFocus] = useState<string | undefined>(undefined);
  /** Opens what an audit entry is about (I10). */
  const openAuditEntry = (e: AuditRevision) => {
    const gone = () => notify.error(`${e.entityId} no longer exists.`);
    switch (e.entityType as string) {
      case "Asset":
        return db.assets.some((a) => a.id === e.entityId) ? openAsset(e.entityId) : gone();
      case "Calibration Record": {
        const r = db.records.find((x) => x.recordId === e.entityId);
        return r ? openAsset(r.assetId, r.recordId) : gone();
      }
      case "Calibration Draft": {
        const d = db.drafts.find((x) => x.id === e.entityId);
        return d ? openAsset(d.assetId) : gone();
      }
      case "Work Order":
        return db.workOrders.some((w) => w.id === e.entityId) ? openWorkOrder(e.entityId) : gone();
      case "Send-out": {
        const so = db.sendOuts.find((x) => x.id === e.entityId);
        return so ? showContractor(so.contractorId) : gone();
      }
      case "Contractor":
      case "Organization":
        return db.contractors.some((c) => c.id === e.entityId) ? showContractor(e.entityId) : gone();
      case "Sheet Template":
        return db.templates.some((t) => t.id === e.entityId) ? showSheet(e.entityId) : gone();
      case "Procedure":
        return setActiveTab("templates");
      case "Purchase Order":
        return db.purchaseOrders.some((p) => p.id === e.entityId) ? openPo(e.entityId) : gone();
      case "Invoice":
        return db.invoices.some((i) => i.id === e.entityId) ? openInvoice(e.entityId) : gone();
      case "Uncertainty Budget":
        setTablesAttentionOnly(false);
        setTableFocus(undefined);
        setTablesKey((k) => k + 1);
        return setActiveTab("uncertainty");
      case "Uncertainty Table":
        setTablesAttentionOnly(false);
        setTableFocus(e.entityId);
        setTablesKey((k) => k + 1);
        return setActiveTab("uncertainty");
      default:
        return setActiveTab("settings");
    }
  };
  const showAssets = (preset: AssetsPreset) => {
    setAssetsPreset(preset);
    setAssetsPageKey((k) => k + 1);
    setSearchQuery("");
    setActiveTab("assets");
  };
  // Data comes from the data layer (src/data); this component only keeps UI state.
  const db = useDb();
  const assetViews = useAssetViews();
  const currentUser = useCurrentUser();
  const { templates, records, settings } = db;

  const [isWorksheetOpen, setIsWorksheetOpen] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  // The calibration screen loads the first time it opens, then stays (so it can animate closed).
  const [runLoaded, setRunLoaded] = useState(false);
  if (isWorksheetOpen && !runLoaded) setRunLoaded(true);
  const saveStatus = useSyncExternalStore(subscribeSaveStatus, getSaveStatus, getSaveStatus);
  // Asset form: open for a new asset (editAssetId null) or to edit one.
  const [isAssetFormOpen, setIsAssetFormOpen] = useState(false);
  const [editAssetId, setEditAssetId] = useState<string | null>(null);
  const [lifecycleAssetIds, setLifecycleAssetIds] = useState<string[]>([]);
  const confirm = useConfirm();
  const [triggerCreateOrg, setTriggerCreateOrg] = useState(false);
  const [triggerCreateTemplate, setTriggerCreateTemplate] = useState(false);
  const [worksheetAssetId, setWorksheetAssetId] = useState<string | undefined>(undefined);
  const [newAssetFormKey, setNewAssetFormKey] = useState(0);

  const today = useToday();
  const tablesAttention = useMemo(() => tablesNeedingAttention(db, today).length, [db, today]);
  const reviewCount = useMemo(() => openReviewCount(db), [db]);
  // Each page opens at the top, not where the last page was scrolled to.
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [activeTab, selectedAssetId, openRecordId]);
  // The final eight tabs. Uncertainty Tables hides when the Uncertainty switch is off (D11).
  const navItems = (
    [
    { id: "dashboard", label: "Overview", icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: "review", label: reviewCount ? `Needs Review (${reviewCount})` : "Needs Review", icon: <ClipboardCheck className="w-4 h-4" /> },
    { id: "assets", label: "Assets", icon: <Gauge className="w-4 h-4" /> },
    { id: "organizations", label: "Vendors & Contractors", icon: <Building2 className="w-4 h-4" /> },
    { id: "templates", label: "Sheet Templates", icon: <FileSpreadsheet className="w-4 h-4" /> },
    ...(settings.uncertaintyOn
      ? [
          {
            id: "uncertainty" as NavTab,
            label: tablesAttention ? `Uncertainty Tables (${tablesAttention})` : "Uncertainty Tables",
            icon: <Sigma className="w-4 h-4" />,
          },
        ]
      : []),
    { id: "audit", label: "Audit History", icon: <History className="w-4 h-4" /> },
    { id: "calendar", label: "Calendar", icon: <CalendarDays className="w-4 h-4" /> },
    { id: "purchasing", label: "Purchasing", icon: <ShoppingCart className="w-4 h-4" /> },
    { id: "reports", label: "Reports", icon: <FileBarChart className="w-4 h-4" /> },
    { id: "connections", label: "Connections", icon: <Plug className="w-4 h-4" /> },
    ] as { id: NavTab; label: string; icon: React.ReactNode }[]
  ).filter((t) => canOpenTab(db, t.id));
  const allNavItems = [...navItems, { id: "settings" as NavTab, label: "Settings", icon: <Settings className="w-4 h-4" /> }];

  // Apply the saved appearance, and follow the OS when the theme is "System".
  useEffect(() => {
    applyAppearance(settings);
    if (settings.theme !== "System") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => applyAppearance(settings);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [settings]);

  // Leave a tab the current user's role doesn't open (after switching user, or a role change).
  useEffect(() => {
    if (!canOpenTab(db, activeTab)) setActiveTab("dashboard");
  }, [db, activeTab]);

  // Leave the Uncertainty Tables tab if the switch is turned off.
  useEffect(() => {
    if (!settings.uncertaintyOn && activeTab === "uncertainty") setActiveTab("dashboard");
  }, [settings.uncertaintyOn, activeTab]);

  const renderNavItem = (item: { id: NavTab; label: string; icon: React.ReactNode }) => {
    const isActive = activeTab === item.id && !selectedAssetId;
    return (
      <button
        key={item.id}
        onClick={() => {
          if (item.id === "audit") {
            setAuditFocus(undefined);
            setAuditKey((k) => k + 1);
          }
          if (item.id === "uncertainty") {
            setTableFocus(undefined);
            setTablesAttentionOnly(false);
            setTablesKey((k) => k + 1);
          }
          if (item.id === "assets" && activeTab !== "assets") {
            setAssetsPreset(undefined);
            setAssetsPageKey((k) => k + 1);
          }
          setActiveTab(item.id);
        }}
        className={`relative w-full flex items-center gap-3 px-3 py-2 text-xs font-medium rounded-lg cursor-pointer ${
          isActive ? "text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
        }`}
      >
        {isActive && (
          <motion.div
            layoutId="active-nav-pill"
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            className="absolute inset-0 bg-zinc-800/90 border border-zinc-700/60 rounded-lg"
          />
        )}
        <span className="relative z-10 flex items-center gap-3 text-left">
          {item.icon}
          {item.label}
        </span>
      </button>
    );
  };

  const renderPrimaryAction = () => {
    const actionConfig: Partial<Record<NavTab, { label: string; onClick: () => void }>> = {
      organizations: {
        label: "Add Contractor",
        onClick: () => setTriggerCreateOrg(true),
      },
      assets: {
        label: "Add Asset",
        onClick: () => {
          setNewAssetFormKey((k) => k + 1);
          setEditAssetId(null);
          setIsAssetFormOpen(true);
        },
      },
      templates: {
        label: "New Sheet Template",
        onClick: () => setTriggerCreateTemplate(true),
      },
    };

    const needs: Partial<Record<NavTab, Permission>> = { organizations: "sendouts", assets: "assets.edit", templates: "library" };
    const current = actionConfig[activeTab];
    if (!current) return null;
    const perm = needs[activeTab];
    if (perm && !can(db, perm)) return null;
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



  return (
    <div className="flex flex-col h-screen w-screen bg-zinc-950 text-zinc-100 select-none overflow-hidden border border-zinc-800/80">
      <WindowResizeHandles />
      {signingIn && <SignIn onDone={() => setSigningIn(false)} onCancel={() => setSigningIn(false)} />}
      <AlertsWatcher onShowDue={() => showAssets({ statuses: ["Overdue", "Due Soon", "Out of Tolerance", "Needs Review"] })} />
      {/* The title bar stays above every popup (z-[60] > the z-40/z-50 overlays), so the window can
          always be moved, minimized, maximized and closed. Popups start below it (top-11). */}
      <header
        data-tauri-drag-region
        className="relative z-[60] h-11 flex items-center justify-between px-4 bg-zinc-950/90 border-b border-zinc-800/80 shrink-0"
      >
        <div className="flex items-center gap-2.5 pointer-events-none">
          <div className="w-5 h-5 rounded-md bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center">
            <SlidersHorizontal className="w-3 h-3 text-indigo-400" />
          </div>
          <span className="text-xs font-semibold tracking-wide text-zinc-200">
            CALIBRALAB <span className="text-zinc-500 font-normal">Calibration Suite</span>
          </span>
        </div>

        <div className="relative w-[min(30rem,40vw)]">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Asset ID, serial, model, cert… (Enter opens a match)"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (e.target.value && (activeTab !== "assets" || selectedAssetId)) setActiveTab("assets");
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearchQuery("");
              if (e.key === "Enter") {
                // An exact asset ID, serial, RFID tag or old ID opens that asset (D7 step 1).
                const q = searchQuery.trim().toLowerCase();
                const hit = assetViews.find((a) => [a.id, a.serial, a.rfidTag, a.legacyId].some((v) => v && v.toLowerCase() === q));
                // A PO number or an invoice number opens that PO or invoice.
                const poHit = db.purchaseOrders.find((p) => p.number.toLowerCase() === q);
                const invHit = db.invoices.find((i) => i.invoiceNumber.toLowerCase() === q);
                if (hit) {
                  openAsset(hit.id);
                  setSearchQuery("");
                } else if (poHit || invHit) {
                  if (poHit) openPo(poHit.id);
                  else openInvoice(invHit!.id);
                  setSearchQuery("");
                } else if (q) setActiveTab("assets");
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
          <nav className="space-y-1 overflow-y-auto">
            {navItems.map(renderNavItem)}
          </nav>

          <div className="p-3 rounded-xl bg-zinc-900/80 border border-zinc-800/80 space-y-2">
            {/* Signed-in user, their role and what they see. */}
            <div className="text-[0.75rem] space-y-0.5">
              <div className="text-zinc-200 font-medium truncate" title={currentUser.name}>
                {currentUser.name}
              </div>
              <div className="text-zinc-500 truncate" title={`${roleOf(db, currentUser.id).name} · ${scopeSummary(db)}`}>
                {roleOf(db, currentUser.id).name}
                {roleOf(db, currentUser.id).scope !== "all" && <span className="block text-amber-300/80">{scopeSummary(db)}</span>}
              </div>
              <button type="button" onClick={() => setSigningIn(true)} className="mt-1 text-indigo-300 hover:text-indigo-200 cursor-pointer">
                Switch user
              </button>
              {saveStatus.shared && (
                <span className={`block mt-1 ${saveStatus.offline ? "text-rose-300" : "text-zinc-500"}`} title="This PC works on a shared database server">
                  {saveStatus.offline ? "Shared server: can't reach it" : "Shared server"}
                </span>
              )}
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-zinc-800/80">
              {/* Settings gear and notifications bell, pinned apart from the tabs (D8, D12). */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="Settings"
                  aria-label="Settings"
                  onClick={() => setActiveTab("settings")}
                  className={`p-2 rounded-lg cursor-pointer ${
                    activeTab === "settings"
                      ? "bg-zinc-800 text-zinc-100"
                      : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70"
                  }`}
                >
                  <Settings className="w-4 h-4" />
                </button>
                <NotificationsBell
                  onOpenAlert={(alert) => {
                    if (alert.target.type === "Asset") openAsset(alert.target.id);
                    if (alert.target.type === "Contractor") showContractor(alert.target.id);
                    if (alert.target.type === "Invoice") openInvoice(alert.target.id);
                    if (alert.target.type === "Settings") setActiveTab("settings");
                  }}
                />
              </div>
              {(() => {
                // Due count: overdue and due-soon assets, opening the Assets list on them.
                const overdue = assetViews.filter((a) => a.lifecycle === "Active" && a.status === "Overdue").length;
                const soon = assetViews.filter((a) => a.lifecycle === "Active" && a.status === "Due Soon").length;
                return (
                  <button
                    type="button"
                    onClick={() => showAssets({ statuses: ["Overdue", "Due Soon"] })}
                    title="Assets overdue or coming due"
                    className="text-[0.75rem] font-mono text-right leading-tight hover:underline cursor-pointer"
                  >
                    <span className={overdue ? "text-orange-400" : "text-zinc-500"}>{overdue} overdue</span>
                    <span className="block text-amber-300/90">{soon} due soon</span>
                  </button>
                );
              })()}
            </div>
          </div>
        </aside>

        <main ref={mainRef} className="flex-1 overflow-y-auto px-6 py-6 2xl:px-10 bg-zinc-950">
          <Suspense fallback={null}>
          <AnimatePresence mode="wait">
            <motion.div
              key={selectedAssetId ? `asset-${selectedAssetId}` : activeTab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-[150rem] mx-auto space-y-6"
            >
              {selectedAssetId ? (
                <AssetDetailPage
                  assetId={selectedAssetId}
                  openRecordId={openRecordId}
                  onBack={back}
                  onOpenRecord={(recordId) => go({ tab: activeTab, assetId: selectedAssetId, recordId })}
                  onStartCalibration={(id) => {
                    if (!allowed("calibrate")) return;
                    setWorksheetAssetId(id);
                    setIsWorksheetOpen(true);
                  }}
                  onEdit={(id) => {
                    setNewAssetFormKey((k) => k + 1);
                    setEditAssetId(id);
                    setIsAssetFormOpen(true);
                  }}
                  onDeactivate={(id) => setLifecycleAssetIds([id])}
                  onReactivate={async (id) => {
                    if (await confirm({ title: `Make ${id} active again?`, message: "It goes back into due lists and pickers.", confirmLabel: "Make active" })) {
                      withToast(api.setAssetLifecycle(id, "Active", "Made active again"), `${id} is active again`).catch(() => {});
                    }
                  }}
                  onSendOut={openSendOut}
                  onReceive={(so, assetId) => setReceiveReq({ so, assetId })}
                  onOpenContractor={showContractor}
                  onOpenSheet={showSheet}
                  onMakeSheet={makeSheetFor}
                  onOpenAsset={(id) => openAsset(id)}
                  onOpenUncertainty={() => setActiveTab("uncertainty")}
                  onOpenWorkOrder={openWorkOrder}
                  onShowAudit={(id, name) => showAudit({ type: "Asset", id, name })}
                  onOpenPo={openPo}
                  onReplace={(id) => setReplaceId(id)}
                />
              ) : (
              <>
              <div className="flex items-center justify-between">
                <div className="flex items-start gap-2">
                  {backStack.length > 0 && (
                    <button type="button" onClick={back} title="Back" aria-label="Back" className="mt-0.5 p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                  )}
                  <div>
                  <h1 className="text-xl font-semibold text-zinc-100">
                    {allNavItems.find((i) => i.id === activeTab)?.label.replace(/ \(\d+\)$/, "")}
                  </h1>
                  <p className="text-xs text-zinc-400 mt-0.5">{TAB_SUBTITLES[activeTab]}</p>
                  </div>
                </div>
                {renderPrimaryAction()}
              </div>

              {activeTab === "dashboard" && (
                <OverviewPage
                  onOpenAsset={(id) => openAsset(id)}
                  onStartCalibration={(id) => {
                    if (!allowed("calibrate")) return;
                    setWorksheetAssetId(id);
                    setIsWorksheetOpen(true);
                  }}
                  onSendOut={openSendOut}
                  onShowAssets={showAssets}
                  onShowReview={() => setActiveTab("review")}
                  onShowCalendar={() => setActiveTab("calendar")}
                  onOpenWorkOrder={openWorkOrder}
                  onShowPurchasing={showPurchasing}
                  onShowTables={() => {
                    setTableFocus(undefined);
                    setTablesAttentionOnly(true);
                    setTablesKey((k) => k + 1);
                    setActiveTab("uncertainty");
                  }}
                  onOpenCertificate={(certNumber) => {
                    const r = records.find((x) => x.certNumber === certNumber);
                    if (r) openAsset(r.assetId, r.recordId);
                  }}
                />
              )}

              {activeTab === "organizations" && (
                <OrganizationsPage
                  key={contractorsKey}
                  initialContractorId={contractorFocus}
                  onOpenAsset={(id) => openAsset(id)}
                  externalCreateTrigger={triggerCreateOrg}
                  onConsumeCreateTrigger={() => setTriggerCreateOrg(false)}
                  onOpenPo={openPo}
                  onOpenInvoice={openInvoice}
                  onNewPo={(vendorId) => setPoTarget({ kind: "new", vendorId, key: Date.now() })}
                />
              )}

              {activeTab === "assets" && (
                <AssetsPage
                  key={assetsPageKey}
                  onOpenAsset={(id) => openAsset(id)}
                  externalQuery={searchQuery}
                  preset={assetsPreset}
                />
              )}

              {activeTab === "templates" && (
                <SheetTemplatesPage
                  key={sheetsKey}
                  initialViewId={sheetFocus}
                  onOpenAsset={(id) => openAsset(id)}
                  externalCreateTrigger={triggerCreateTemplate}
                  onConsumeCreateTrigger={() => setTriggerCreateTemplate(false)}
                />
              )}

              {activeTab === "audit" && <AuditHistoryPage key={auditKey} initialFocus={auditFocus} onOpen={openAuditEntry} />}

              {activeTab === "uncertainty" && <UncertaintyTablesPage key={tablesKey} initialAttention={tablesAttentionOnly} initialEditId={tableFocus} />}

              {activeTab === "review" && <NeedsReviewPage onOpenAsset={(id, recordId) => openAsset(id, recordId)} />}

              {activeTab === "calendar" && (
                <CalendarPage
                  onOpenAsset={(id) => openAsset(id)}
                  onOpenWorkOrder={openWorkOrder}
                  onNewWorkOrder={(date, ids) => newWorkOrder(date, ids)}
                  onSuggestPlan={() => setPlanOpen(true)}
                />
              )}

              {activeTab === "reports" && <ReportsPage onOpenAsset={openAsset} />}
              {activeTab === "connections" && <ConnectionsPage />}
              {activeTab === "purchasing" && (
                <PurchasingPage
                  key={purchasingKey}
                  initial={purchasingFilter}
                  onOpenPo={openPo}
                  onOpenInvoice={openInvoice}
                  onNewPo={() => setPoTarget({ kind: "new", key: Date.now() })}
                  onNewInvoice={() => setInvTarget({ kind: "new", key: Date.now() })}
                />
              )}

              {activeTab === "settings" && (
                <SettingsPage
                  settings={settings}
                  onSave={(patch) => withToast(api.saveSettings(patch), "Settings saved")}
                />
              )}
              </>
              )}
            </motion.div>
          </AnimatePresence>
          </Suspense>
        </main>

        <AssetFormModal
          key={`asset-form-${newAssetFormKey}`}
          isOpen={isAssetFormOpen}
          asset={editAssetId ? assetViews.find((a) => a.id === editAssetId) : null}
          onClose={() => setIsAssetFormOpen(false)}
          onSaved={(id) => openAsset(id)}
        />

        <LifecycleModal assetIds={lifecycleAssetIds} onClose={() => setLifecycleAssetIds([])} />

        {planOpen && (
          <PlanModal
            onClose={() => setPlanOpen(false)}
            onOpenDay={(date, ids, onCreated) => newWorkOrder(date, ids, onCreated)}
            onSendOut={openSendOutMany}
            onOpenSettings={() => {
              setPlanOpen(false);
              setActiveTab("settings");
            }}
          />
        )}
        {/* After the plan popup so a day opens on top of it; before the run so the run opens on top. */}
        {woTarget && (
          <WorkOrderModal
            key={woTarget.key}
            target={woTarget}
            onClose={() => setWoTarget(null)}
            onCreated={(wo) => {
              woTarget.onCreated?.();
              if (!planOpen) setWoTarget({ kind: "existing", id: wo.id, key: Date.now() });
            }}
            onStartCalibration={(id) => {
              if (!allowed("calibrate")) return;
              setWorksheetAssetId(id);
              setIsWorksheetOpen(true);
            }}
            onSendOut={openSendOutMany}
            onOpenAsset={(id, recordId) => {
              setWoTarget(null);
              setPlanOpen(false);
              openAsset(id, recordId);
            }}
          />
        )}

        {sendOutReq && (
          <SendOutModal
            key={sendOutReq.key}
            open
            contractorId={sendOutReq.contractorId}
            assetIds={sendOutReq.assetIds}
            onClose={() => setSendOutReq(null)}
          />
        )}
        {receiveReq && (
          <ReceiveModal
            key={`${receiveReq.so.id}:${receiveReq.assetId}`}
            sendOut={receiveReq.so}
            assetId={receiveReq.assetId}
            onClose={() => setReceiveReq(null)}
          />
        )}

        {poTarget && (
          <PurchaseOrderModal
            key={poTarget.key}
            target={poTarget}
            onClose={() => setPoTarget(null)}
            onCreated={(po) => setPoTarget({ kind: "existing", id: po.id, key: Date.now() })}
            onOpenInvoice={openInvoice}
            onNewInvoice={(vendorId, poId) => setInvTarget({ kind: "new", vendorId, poId, key: Date.now() })}
            onCreateAsset={(poId, lineId) => setAssetFromLine({ poId, lineId, key: Date.now() })}
            onCheckIn={(soId, assetId) => {
              const so = db.sendOuts.find((x) => x.id === soId);
              if (so) setReceiveReq({ so, assetId });
            }}
            onOpenAsset={(id) => {
              setPoTarget(null);
              openAsset(id);
            }}
          />
        )}
        {invTarget && (
          <InvoiceModal
            key={invTarget.key}
            target={invTarget}
            onClose={() => setInvTarget(null)}
            onCreated={(inv) => setInvTarget({ kind: "existing", id: inv.id, key: Date.now() })}
            onOpenPo={(id) => {
              setInvTarget(null);
              openPo(id);
            }}
          />
        )}
        {replaceId && (
          <ReplaceAssetModal
            assetId={replaceId}
            onClose={() => setReplaceId(null)}
            onDone={(po) => {
              setReplaceId(null);
              openPo(po.id);
            }}
          />
        )}
        {assetFromLine &&
          (() => {
            const po = db.purchaseOrders.find((p) => p.id === assetFromLine.poId);
            const line = po?.lines.find((l) => l.id === assetFromLine.lineId);
            const old = line?.replacesAssetId ? assetViews.find((a) => a.id === line.replacesAssetId) : undefined;
            return (
              <AssetFormModal
                key={`from-line-${assetFromLine.key}`}
                isOpen
                copyFrom={old ?? null}
                subtitle={`From ${po?.number}: ${line?.description}${old ? ` (replaces ${old.id}; details copied from it)` : ""}`}
                onClose={() => setAssetFromLine(null)}
                onSaved={(id) => {
                  withToast(api.linkAssetToPoLine(assetFromLine.poId, assetFromLine.lineId, id), `${id} linked to ${po?.number}`).catch(() => {});
                  setAssetFromLine(null);
                }}
              />
            );
          })()}

        <Suspense fallback={null}>
        {runLoaded && <NewCalibrationModal
          isOpen={isWorksheetOpen}
          assets={assetViews}
          templates={templates}
          preselectedAssetId={worksheetAssetId}
          onClose={() => setIsWorksheetOpen(false)}
          onFinalized={(record) => {
            // Started from a work order: stay on it, and offer the certificate.
            if (woTarget) {
              toast.success(`${record.assetId} calibrated · ${record.certNumber}`, {
                action: { label: "Open", onClick: () => { setWoTarget(null); openAsset(record.assetId, record.recordId); } },
              });
              return;
            }
            openAsset(record.assetId, record.recordId);
          }}
          onMakeSheet={makeSheetFor}
        />}
        {/* After the run so it opens on top of it. */}
        {designerMode && <SheetDesignerModal key={designerKey} mode={designerMode} onClose={() => setDesignerMode(null)} />}
        </Suspense>
      </div>
    </div>
  );
}

export function App() {
  const settings = useDb().settings;
  return (
    <AppErrorBoundary>
      <ConfirmProvider>
        <CalibraLabApp />
      </ConfirmProvider>
      <Toaster
        theme={effectiveTheme(settings.theme)}
        position="bottom-center"
        richColors
        closeButton
      />
    </AppErrorBoundary>
  );
}

export default App;