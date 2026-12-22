import * as api from "../data/api";
import { can } from "../data/permissions";
import { useEffect, useMemo, useState } from "react";
import { stdsOfPoint } from "../utils/standards";
import {
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Download,
  EyeOff,
  Search,
  Upload,
} from "lucide-react";
import { AssetView, CalStatus } from "../types/metrology";
import { StatusBadge } from "../components/StatusBadge";
import { FilterGroup } from "../components/ui/FilterGroup";
import { Toggle } from "../components/ui/Field";
import { ImportAssetsModal } from "../components/ImportAssetsModal";
import { DueDateStyleModal } from "../components/DueDateStyleModal";
import { LifecycleModal } from "../components/LifecycleModal";
import { MoveAssetsModal } from "../components/AssignAssetsModals";
import { useAssetViews, useDb, useToday, useFormatDate } from "../data/hooks";
import { daysBetween } from "../utils/dates";
import { downloadCsv, toCsv } from "../utils/csv";
import { exportRows } from "../utils/assetImport";
import { notify } from "../utils/notify";
import type { AssetsPreset } from "./OverviewPage";

/**
 * Asset listing (D3): a sortable table of every asset, with filters, search (including record
 * fields: cert number, technician, standard used), Show inactive, bulk actions, import and export.
 * Clicking a row opens the asset.
 */

type SortKey = "id" | "name" | "makeModel" | "serial" | "location" | "lastCal" | "dueDate" | "daysLeft" | "status" | "provider";

const COLUMNS: { key: SortKey; label: string; className: string }[] = [
  { key: "id", label: "ID", className: "w-24" },
  { key: "name", label: "Description", className: "" },
  { key: "makeModel", label: "Make / Model", className: "" },
  { key: "serial", label: "Serial", className: "" },
  { key: "location", label: "Location", className: "" },
  { key: "lastCal", label: "Last Cal", className: "w-24" },
  { key: "dueDate", label: "Due", className: "w-24" },
  { key: "daysLeft", label: "Days Left", className: "w-20 text-right" },
  { key: "status", label: "Status", className: "w-36" },
  { key: "provider", label: "Calibrated By", className: "" },
];

const STATUS_ORDER: CalStatus[] = [
  "Overdue",
  "Out of Tolerance",
  "Needs Review",
  "Due Soon",
  "Calibrate Before Use",
  "Sealed",
  "In Tolerance",
  "No Cal Required",
  "Inactive",
];

const DUE_WINDOWS = [
  { id: "", label: "Any time" },
  { id: "overdue", label: "Overdue" },
  { id: "30", label: "Due within 30 days" },
  { id: "60", label: "Due within 60 days" },
  { id: "90", label: "Due within 90 days" },
];

const PAGE = 100;

interface Props {
  onOpenAsset: (assetId: string) => void;
  /** Text typed in the header search box; fills this page's search. */
  externalQuery?: string;
  /** Overview cards open this page with filters already set. */
  preset?: AssetsPreset;
}

export function AssetsPage({ onOpenAsset, externalQuery, preset }: Props) {
  const db = useDb();
  const canEdit = can(db, "assets.edit");
  const fd = useFormatDate();
  const assets = useAssetViews();
  const today = useToday();

  const [query, setQuery] = useState(externalQuery ?? "");
  useEffect(() => {
    if (externalQuery !== undefined) setQuery(externalQuery);
  }, [externalQuery]);

  const [statuses, setStatuses] = useState<string[]>(preset?.statuses ?? []);
  const [custody, setCustody] = useState<string[]>(preset?.custody ?? []);
  const [departments, setDepartments] = useState<string[]>([]);
  const [owners, setOwners] = useState<string[]>([]);
  const [locations, setLocations] = useState<string[]>([]);
  const [providers, setProviders] = useState<string[]>([]);
  const [dueWindow, setDueWindow] = useState(preset?.dueWindow ?? "");
  const [standardUsed, setStandardUsed] = useState("");
  const [standardsOnly, setStandardsOnly] = useState(false);
  const [showInactive, setShowInactive] = useState(false);

  const [sortKey, setSortKey] = useState<SortKey>("dueDate");
  const [sortAsc, setSortAsc] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moveIds, setMoveIds] = useState<string[]>([]);

  const [importOpen, setImportOpen] = useState(false);
  const [styleScope, setStyleScope] = useState<{ ids: string[]; label: string } | null>(null);
  const [lifecycleIds, setLifecycleIds] = useState<string[]>([]);

  const providerLabel = (a: AssetView) => (a.calibrationProvider === "External" ? a.contractorName ?? "Contractor" : "In house");
  const daysLeft = (a: AssetView) => (a.dueDate ? daysBetween(today, a.dueDate) : null);

  // Records per asset, for searching by cert number / technician / standard used (D7).
  const recordText = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of db.records) {
      const prev = map.get(r.assetId) ?? "";
      map.set(r.assetId, `${prev} ${r.certNumber} ${r.recordId} ${r.technician} ${r.standardUsed}`.toLowerCase());
    }
    return map;
  }, [db.records]);

  // Assets calibrated with each standard, for the "Calibrated with standard" filter.
  const calibratedWith = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const r of db.records) {
      for (const p of r.testPoints) {
        for (const sid of stdsOfPoint(p)) {
          if (!map.has(sid)) map.set(sid, new Set());
          map.get(sid)!.add(r.assetId);
        }
      }
    }
    return map;
  }, [db.records]);

  const pool = showInactive ? assets : assets.filter((a) => a.lifecycle === "Active");
  const optionsOf = (pick: (a: AssetView) => string) =>
    Array.from(new Set(pool.map(pick).filter(Boolean))).sort((a, b) => a.localeCompare(b));

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return pool.filter((a) => {
      if (statuses.length && !statuses.includes(a.status)) return false;
      if (departments.length && !departments.includes(a.department)) return false;
      if (owners.length && !owners.includes(a.toolOwner)) return false;
      if (locations.length && !locations.includes(a.location)) return false;
      if (providers.length && !providers.includes(providerLabel(a))) return false;
      if (custody.length && !custody.includes(a.custody)) return false;
      if (standardsOnly && !a.isStandard) return false;
      if (standardUsed && !calibratedWith.get(standardUsed)?.has(a.id)) return false;
      if (dueWindow) {
        const d = daysLeft(a);
        if (d === null) return dueWindow === "overdue";
        if (dueWindow === "overdue" ? d >= 0 : d < 0 || d > Number(dueWindow)) return false;
      }
      if (q) {
        const own = `${a.id} ${a.name} ${a.manufacturer} ${a.model} ${a.serial} ${a.rfidTag ?? ""} ${a.legacyId ?? ""}`.toLowerCase();
        if (!own.includes(q) && !(recordText.get(a.id) ?? "").includes(q)) return false;
      }
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pool, query, statuses, custody, departments, owners, locations, providers, standardsOnly, standardUsed, dueWindow, recordText, calibratedWith, today]);

  const sorted = useMemo(() => {
    const value = (a: AssetView): string | number => {
      switch (sortKey) {
        case "makeModel":
          return `${a.manufacturer} ${a.model}`.toLowerCase();
        case "provider":
          return providerLabel(a).toLowerCase();
        case "daysLeft":
          return daysLeft(a) ?? -1e9;
        case "status":
          return STATUS_ORDER.indexOf(a.status);
        case "lastCal":
          return a.lastCal || "";
        default:
          return String(a[sortKey] ?? "").toLowerCase();
      }
    };
    const out = [...filtered].sort((x, y) => {
      const a = value(x);
      const b = value(y);
      const c = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true });
      return sortAsc ? c : -c;
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, sortKey, sortAsc, today]);

  // Drop selections that are filtered away.
  useEffect(() => {
    const visible = new Set(filtered.map((a) => a.id));
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [filtered]);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) setSortAsc((s) => !s);
    else {
      setSortKey(key);
      setSortAsc(true);
    }
  };

  const allVisibleSelected = sorted.length > 0 && sorted.every((a) => selected.has(a.id));
  const toggleAll = () => setSelected(allVisibleSelected ? new Set() : new Set(sorted.map((a) => a.id)));
  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const exportList = (list: AssetView[]) => {
    const { header, rows } = exportRows(list, db);
    const name = `assets_${today}.csv`;
    downloadCsv(name, toCsv(header, rows));
    notify.success(`Exported ${list.length} asset${list.length === 1 ? "" : "s"} to ${name} (your Downloads folder)`);
  };

  const filtersActive =
    statuses.length + custody.length + departments.length + owners.length + locations.length + providers.length > 0 ||
    Boolean(dueWindow || standardUsed || standardsOnly);
  const clearFilters = () => {
    setStatuses([]);
    setCustody([]);
    setDepartments([]);
    setOwners([]);
    setLocations([]);
    setProviders([]);
    setDueWindow("");
    setStandardUsed("");
    setStandardsOnly(false);
  };

  const standards = assets.filter((a) => a.isStandard);
  const selectedIds = [...selected];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[14rem_minmax(0,1fr)] gap-5 text-xs">
      {/* Filters */}
      <aside className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3 h-fit">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-zinc-200">Filters</span>
          {filtersActive && (
            <button type="button" onClick={clearFilters} className="text-[0.75rem] text-zinc-500 hover:text-zinc-300 cursor-pointer">
              Clear all
            </button>
          )}
        </div>
        <label className="block space-y-1">
          <span className="text-zinc-400">Due</span>
          <select
            value={dueWindow}
            onChange={(e) => setDueWindow(e.target.value)}
            className="w-full h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
          >
            {DUE_WINDOWS.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label}
              </option>
            ))}
          </select>
        </label>
        <FilterGroup
          title="Status"
          options={STATUS_ORDER.filter((s) => pool.some((a) => a.status === s))}
          selected={statuses}
          onChange={setStatuses}
        />
        <FilterGroup title="Where it is" options={optionsOf((a) => a.custody)} selected={custody} onChange={setCustody} />
        <FilterGroup title="Calibrated by" options={optionsOf(providerLabel)} selected={providers} onChange={setProviders} />
        <FilterGroup title="Department" options={optionsOf((a) => a.department)} selected={departments} onChange={setDepartments} />
        <FilterGroup title="Owner" options={optionsOf((a) => a.toolOwner)} selected={owners} onChange={setOwners} />
        <FilterGroup title="Location" options={optionsOf((a) => a.location)} selected={locations} onChange={setLocations} />
        <div className="space-y-1.5 pt-3 border-t border-zinc-800/80">
          <span className="font-semibold text-zinc-300">Standards</span>
          <label className="flex items-center gap-2 text-zinc-300 cursor-pointer select-none">
            <input type="checkbox" className="accent-indigo-500" checked={standardsOnly} onChange={(e) => setStandardsOnly(e.target.checked)} />
            Standards only
          </label>
          <label className="block space-y-1">
            <span className="text-zinc-400">Calibrated with standard</span>
            <select
              value={standardUsed}
              onChange={(e) => setStandardUsed(e.target.value)}
              className="w-full h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
            >
              <option value="">Any</option>
              {standards.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id} ({s.model})
                </option>
              ))}
            </select>
          </label>
        </div>
      </aside>

      {/* Table */}
      <section className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-56">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              placeholder="Search ID, name, model, serial, tag, cert number, technician, standard…"
              onChange={(e) => setQuery(e.target.value)}
              className="w-full h-9 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
            />
          </div>
          <Toggle checked={showInactive} onChange={setShowInactive} label="Show inactive" />
          {canEdit && <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" /> Import
          </button>}
          <button
            type="button"
            disabled={sorted.length === 0}
            onClick={() => exportList(sorted)}
            title="Export the assets shown, in the import's column layout"
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> Export
          </button>
          {canEdit && <button
            type="button"
            disabled={sorted.length === 0}
            onClick={() => setStyleScope({ ids: sorted.map((a) => a.id), label: `the ${sorted.length} asset${sorted.length === 1 ? "" : "s"} shown` })}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 cursor-pointer"
          >
            <CalendarClock className="w-3.5 h-3.5" /> Due-date style
          </button>}
        </div>

        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-indigo-500/10 border border-indigo-500/30">
            <span className="text-indigo-200 font-medium">{selected.size} selected</span>
            <button type="button" onClick={() => exportList(sorted.filter((a) => selected.has(a.id)))} className="px-2.5 py-1 rounded-md text-zinc-200 hover:bg-zinc-800 cursor-pointer">
              Export selected
            </button>
            {canEdit && <>
            <button
              type="button"
              onClick={() => setStyleScope({ ids: selectedIds, label: `${selected.size} selected asset${selected.size === 1 ? "" : "s"}` })}
              className="px-2.5 py-1 rounded-md text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            >
              Due-date style
            </button>
            <button type="button" onClick={() => setMoveIds(selectedIds)} className="px-2.5 py-1 rounded-md text-zinc-200 hover:bg-zinc-800 cursor-pointer">
              Calibrated by…
            </button>
            <button
              type="button"
              onClick={() => setLifecycleIds(selectedIds.filter((id) => assets.find((a) => a.id === id)?.lifecycle === "Active"))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-rose-300 hover:bg-rose-500/10 cursor-pointer"
            >
              <EyeOff className="w-3.5 h-3.5" /> Mark inactive
            </button>
            </>}
            <button type="button" onClick={() => setSelected(new Set())} className="ml-auto px-2.5 py-1 rounded-md text-zinc-400 hover:text-zinc-200 cursor-pointer">
              Clear selection
            </button>
          </div>
        )}

        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 overflow-x-auto">
          <table className="w-full border-collapse">
            <thead className="bg-zinc-900/90 text-zinc-400">
              <tr>
                <th className="w-8 px-3 py-2 text-left">
                  <input type="checkbox" className="accent-indigo-500" checked={allVisibleSelected} onChange={toggleAll} aria-label="Select all shown" />
                </th>
                {COLUMNS.map((c) => (
                  <th key={c.key} className={`px-2 py-2 font-medium text-left whitespace-nowrap ${c.className}`}>
                    <button type="button" onClick={() => toggleSort(c.key)} className="inline-flex items-center gap-1 hover:text-zinc-100 cursor-pointer">
                      {c.label}
                      {sortKey === c.key && (sortAsc ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {sorted.slice(0, limit).map((a) => {
                const d = daysLeft(a);
                return (
                  <tr
                    key={a.id}
                    onClick={() => onOpenAsset(a.id)}
                    className={`cursor-pointer hover:bg-zinc-800/40 ${a.lifecycle !== "Active" ? "opacity-60" : ""} ${selected.has(a.id) ? "bg-indigo-500/5" : ""}`}
                  >
                    <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" className="accent-indigo-500" checked={selected.has(a.id)} onChange={() => toggleOne(a.id)} aria-label={`Select ${a.id}`} />
                    </td>
                    <td className="px-2 py-2 font-mono text-indigo-400 whitespace-nowrap">{a.id}</td>
                    <td className="px-2 py-2 text-zinc-100 min-w-40">
                      {a.name}
                      {a.isStandard && <span className="ml-1.5 px-1.5 py-px rounded bg-indigo-500/15 text-indigo-300 text-[0.6875rem]">STD</span>}
                    </td>
                    <td className="px-2 py-2 text-zinc-300 whitespace-nowrap">
                      {a.manufacturer} {a.model}
                    </td>
                    <td className="px-2 py-2 font-mono text-zinc-400">{a.serial}</td>
                    <td className="px-2 py-2 text-zinc-400 whitespace-nowrap">{a.location || "—"}</td>
                    <td className="px-2 py-2 font-mono text-zinc-400 whitespace-nowrap">{a.lastCal ? fd(a.lastCal) : "Never"}</td>
                    <td className="px-2 py-2 font-mono text-zinc-200 whitespace-nowrap">{a.dueDate ? fd(a.dueDate) : "—"}</td>
                    <td className={`px-2 py-2 font-mono text-right ${d !== null && d < 0 ? "text-orange-400" : "text-zinc-300"}`}>{d ?? "—"}</td>
                    <td className="px-2 py-2">
                      <StatusBadge status={a.status} />
                      {api.isExtended(a) && <span className="ml-1 px-1.5 rounded bg-amber-500/15 text-amber-300" title="Due date extended">Ext.</span>}
                    </td>
                    <td className="px-2 py-2 text-zinc-400 whitespace-nowrap">{providerLabel(a)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {sorted.length === 0 && (
            <div className="p-8 text-center text-zinc-400">
              {assets.length === 0 ? "No assets yet. Add one, or import a CSV." : "No assets match these filters."}
              {filtersActive && (
                <button type="button" onClick={clearFilters} className="ml-2 text-indigo-400 hover:text-indigo-300 cursor-pointer">
                  Clear filters
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between text-zinc-500">
          <span>
            Showing {Math.min(limit, sorted.length)} of {sorted.length}
            {!showInactive && assets.length !== pool.length && ` · ${assets.length - pool.length} inactive hidden`}
          </span>
          {sorted.length > limit && (
            <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
              Show {Math.min(PAGE, sorted.length - limit)} more
            </button>
          )}
        </div>
      </section>

      <ImportAssetsModal open={importOpen} onClose={() => setImportOpen(false)} />
      <DueDateStyleModal
        key={styleScope?.label ?? "none"}
        open={styleScope !== null}
        assetIds={styleScope?.ids ?? []}
        scopeLabel={styleScope?.label ?? ""}
        onClose={() => setStyleScope(null)}
      />
      <MoveAssetsModal assetIds={moveIds} onClose={() => setMoveIds([])} onDone={() => setSelected(new Set())} />
      <LifecycleModal assetIds={lifecycleIds} onClose={() => setLifecycleIds([])} onDone={() => setSelected(new Set())} />
    </div>
  );
}
