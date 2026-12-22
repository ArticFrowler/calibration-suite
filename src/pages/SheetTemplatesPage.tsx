import { useEffect, useMemo, useState } from "react";
import { Archive, BookOpen, ChevronDown, ChevronRight, Copy, FileSpreadsheet, FolderTree, Pencil, RotateCcw, Search } from "lucide-react";
import { CalibrationSheetTemplate } from "../types/metrology";
import { DesignerMode, SheetDesignerModal } from "../components/SheetDesignerModal";
import { TemplateViewModal } from "../components/TemplateViewModal";
import { TaxonomyModal } from "../components/TaxonomyModal";
import { ProceduresModal } from "../components/ProceduresModal";
import { ReasonModal } from "../components/AssignAssetsModals";
import { Select, Toggle } from "../components/ui/Field";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { templatePointCount, templateUsage } from "../data/views";
import { withToast } from "../utils/notify";

/**
 * Sheet Templates (D4): every calibration sheet in one list, grouped, sorted and filtered with
 * dropdowns. Opening one shows it read-only with its revisions; Edit opens the Sheet Designer.
 */

interface Props {
  onOpenAsset: (assetId: string) => void;
  /** Opens with this sheet showing (from the asset drawer). */
  initialViewId?: string;
  externalCreateTrigger?: boolean;
  onConsumeCreateTrigger?: () => void;
}

type GroupBy = "none" | "department" | "manufacturer" | "type" | "subtype" | "procedure";
type SortBy = "name" | "model" | "updated" | "points";

const GROUP_LABELS: Record<GroupBy, string> = {
  none: "No grouping",
  department: "Department",
  manufacturer: "Manufacturer",
  type: "Discipline",
  subtype: "Sub-discipline",
  procedure: "Procedure",
};

const SORT_LABELS: Record<SortBy, string> = {
  name: "Name",
  model: "Model",
  updated: "Last updated",
  points: "Number of points",
};

export function SheetTemplatesPage({ onOpenAsset, initialViewId, externalCreateTrigger, onConsumeCreateTrigger }: Props) {
  const db = useDb();
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [makeFilter, setMakeFilter] = useState("");
  const [deptFilter, setDeptFilter] = useState("");
  const [groupBy, setGroupBy] = useState<GroupBy>("type");
  const [sortBy, setSortBy] = useState<SortBy>("name");
  const [showRetired, setShowRetired] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const [designer, setDesigner] = useState<DesignerMode | null>(null);
  const [designerKey, setDesignerKey] = useState(0);
  const [viewId, setViewId] = useState<string | null>(initialViewId ?? null);
  const [taxonomyOpen, setTaxonomyOpen] = useState(false);
  const [proceduresOpen, setProceduresOpen] = useState(false);
  const [retiring, setRetiring] = useState<CalibrationSheetTemplate | null>(null);

  const openDesigner = (mode: DesignerMode) => {
    setViewId(null);
    setDesignerKey((k) => k + 1);
    setDesigner(mode);
  };

  useEffect(() => {
    if (externalCreateTrigger) {
      openDesigner({ kind: "new", typeId: typeFilter || undefined });
      onConsumeCreateTrigger?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalCreateTrigger, onConsumeCreateTrigger]);

  const typeName = (id: string) => db.taxonomy.find((t) => t.id === id)?.name ?? "Unknown type";
  const subtypeName = (id: string) => db.taxonomy.flatMap((t) => t.subtypes).find((s) => s.id === id)?.name ?? "Unknown sub-discipline";
  const deptName = (id?: string) => (id ? db.departments.find((d) => d.id === id)?.name ?? "Unknown department" : "No department");
  const procLabel = (id?: string) => {
    const p = db.procedures.find((x) => x.id === id);
    return p ? `${p.number} Rev ${p.revision || "—"}` : "";
  };
  const makes = useMemo(() => [...new Set(db.templates.map((t) => t.make))].sort((a, b) => a.localeCompare(b)), [db.templates]);

  // Which assets each sheet is used for; departments come from those assets, not the sheet.
  const usageOf = useMemo(() => new Map(db.templates.map((t) => [t.id, templateUsage(db, t.id)])), [db]);
  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return db.templates
      .filter((t) => showRetired || t.active)
      .filter((t) => !typeFilter || t.typeId === typeFilter)
      .filter((t) => !makeFilter || t.make === makeFilter)
      .filter((t) => {
        if (!deptFilter) return true;
        const deps = usageOf.get(t.id)?.departmentIds ?? [];
        return deptFilter === "none" ? deps.length === 0 : deps.includes(deptFilter);
      })
      .filter((t) => !q || `${t.id} ${t.name} ${t.make} ${t.model} ${procLabel(t.procedureId)}`.toLowerCase().includes(q));
  }, [db.templates, search, typeFilter, makeFilter, deptFilter, showRetired, usageOf]);

  const groups = useMemo(() => {
    const keyOf = (t: CalibrationSheetTemplate): string => {
      switch (groupBy) {
        case "department": {
          const deps = usageOf.get(t.id)?.departmentIds ?? [];
          return deps.length ? deps.map((d) => deptName(d)).join(", ") : "Not used by any asset";
        }
        case "manufacturer":
          return t.make || "—";
        case "type":
          return typeName(t.typeId);
        case "subtype":
          return `${typeName(t.typeId)} → ${subtypeName(t.subtypeId)}`;
        case "procedure":
          return procLabel(t.procedureId) || "No procedure";
        default:
          return "All sheets";
      }
    };
    const cmp = (a: CalibrationSheetTemplate, b: CalibrationSheetTemplate) => {
      switch (sortBy) {
        case "model":
          return a.model.localeCompare(b.model) || a.name.localeCompare(b.name);
        case "updated":
          return b.updatedAt.localeCompare(a.updatedAt);
        case "points":
          return templatePointCount(b) - templatePointCount(a) || a.name.localeCompare(b.name);
        default:
          return a.name.localeCompare(b.name);
      }
    };
    const map = new Map<string, CalibrationSheetTemplate[]>();
    for (const t of list) {
      const k = keyOf(t);
      map.set(k, [...(map.get(k) ?? []), t]);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, items]) => ({ key, items: [...items].sort(cmp) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, groupBy, sortBy, db.taxonomy, db.departments, usageOf]);

  const restore = (t: CalibrationSheetTemplate) => withToast(api.setTemplateActive(t.id, true), `${t.name} restored`).catch(() => {});
  const filtersOn = Boolean(search || typeFilter || makeFilter || deptFilter);

  return (
    <div className="space-y-4 text-xs">
      {/* One compact bar: search, filters, grouping and sort (D4 steps 2-4) */}
      <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-zinc-900/50 border border-zinc-800/80">
        <div className="relative w-60">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            placeholder="Search name, make, model, procedure…"
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-9 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
          />
        </div>
        <div className="w-40">
          <Select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Discipline">
            <option value="">All types</option>
            {db.taxonomy.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-36">
          <Select value={makeFilter} onChange={(e) => setMakeFilter(e.target.value)} aria-label="Manufacturer">
            <option value="">All makes</option>
            {makes.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </Select>
        </div>
        <div className="w-40">
          <Select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label="Department">
            <option value="">Used in any department</option>
            {db.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
            <option value="none">Not used by any asset</option>
          </Select>
        </div>
        <span className="mx-1 h-6 w-px bg-zinc-800" />
        <label className="flex items-center gap-1.5 text-zinc-400">
          Group by
          <span className="w-36">
            <Select value={groupBy} onChange={(e) => setGroupBy(e.target.value as GroupBy)}>
              {(Object.keys(GROUP_LABELS) as GroupBy[]).map((g) => (
                <option key={g} value={g}>
                  {GROUP_LABELS[g]}
                </option>
              ))}
            </Select>
          </span>
        </label>
        <label className="flex items-center gap-1.5 text-zinc-400">
          Sort by
          <span className="w-36">
            <Select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)}>
              {(Object.keys(SORT_LABELS) as SortBy[]).map((k) => (
                <option key={k} value={k}>
                  {SORT_LABELS[k]}
                </option>
              ))}
            </Select>
          </span>
        </label>
        <Toggle checked={showRetired} onChange={setShowRetired} label="Show retired" />
        <button type="button" onClick={() => setProceduresOpen(true)} className="ml-auto inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
          <BookOpen className="w-3.5 h-3.5 text-indigo-400" /> Procedures
        </button>
        <button type="button" onClick={() => setTaxonomyOpen(true)} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
          <FolderTree className="w-3.5 h-3.5 text-indigo-400" /> Types & subtypes
        </button>
      </div>

      <div className="flex items-center justify-between text-zinc-500">
        <span>
          {list.length} sheet{list.length === 1 ? "" : "s"}
          {filtersOn && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setTypeFilter("");
                setMakeFilter("");
                setDeptFilter("");
              }}
              className="ml-2 text-indigo-400 hover:underline cursor-pointer"
            >
              Clear filters
            </button>
          )}
        </span>
        {groupBy !== "none" && groups.length > 1 && (
          <button
            type="button"
            onClick={() => setCollapsed((c) => (c.size ? new Set() : new Set(groups.map((g) => g.key))))}
            className="text-indigo-400 hover:underline cursor-pointer"
          >
            {collapsed.size ? "Expand all" : "Collapse all"}
          </button>
        )}
      </div>

      {list.length === 0 && (
        <div className="p-8 rounded-xl border border-zinc-800/80 text-center text-zinc-500">
          {db.templates.length ? "No sheets match these filters." : "No sheets yet. Use New Sheet to make one."}
        </div>
      )}

      {groups.map((g) => {
        const open = groupBy === "none" || !collapsed.has(g.key);
        return (
          <section key={g.key} className="space-y-2">
            {groupBy !== "none" && (
              <button
                type="button"
                onClick={() =>
                  setCollapsed((c) => {
                    const n = new Set(c);
                    if (n.has(g.key)) n.delete(g.key);
                    else n.add(g.key);
                    return n;
                  })
                }
                className="flex items-center gap-1.5 text-zinc-300 font-semibold hover:text-zinc-100 cursor-pointer"
              >
                {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                {g.key}
                <span className="px-1.5 rounded-md bg-zinc-800 text-zinc-400 font-mono font-normal">{g.items.length}</span>
              </button>
            )}
            {open &&
              g.items.map((t) => {
                const usage = usageOf.get(t.id) ?? { assetIds: [], departmentIds: [], recordCount: 0 };
                const points = templatePointCount(t);
                return (
                  <div
                    key={t.id}
                    className={`p-3.5 rounded-xl bg-zinc-900/40 border border-zinc-800/80 hover:border-zinc-700 flex items-center gap-4 ${t.active ? "" : "opacity-60"}`}
                  >
                    <button type="button" onClick={() => setViewId(t.id)} className="flex-1 min-w-0 text-left space-y-1 cursor-pointer">
                      <span className="flex flex-wrap items-center gap-2">
                        <FileSpreadsheet className="w-4 h-4 text-indigo-400 shrink-0" />
                        <span className="text-sm font-semibold text-zinc-100">{t.name}</span>
                        <span className="font-mono text-zinc-500">Rev {t.revision}</span>
                        {!t.active && <span className="px-1.5 rounded bg-zinc-800 text-zinc-400">Retired</span>}
                      </span>
                      <span className="block text-zinc-400">
                        {t.make} · <span className="font-mono">{t.model}</span> · {typeName(t.typeId)} → {subtypeName(t.subtypeId)}
                        {usage.departmentIds.length > 0 && ` · ${usage.departmentIds.map((d) => deptName(d)).join(", ")}`}
                      </span>
                      <span className="block text-zinc-500">
                        {points} point{points === 1 ? "" : "s"} in {t.sections.length} section{t.sections.length === 1 ? "" : "s"} · {procLabel(t.procedureId) || "no procedure"} · updated{" "}
                        {t.updatedAt.slice(0, 10)} · {usage.recordCount} record{usage.recordCount === 1 ? "" : "s"} run on it
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewId(t.id)}
                      title={usage.assetIds.length ? `Used for ${usage.assetIds.join(", ")}` : "No active asset uses this sheet"}
                      className={`shrink-0 w-24 py-1.5 rounded-lg border text-center cursor-pointer ${usage.assetIds.length ? "border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/15" : "border-zinc-800 hover:bg-zinc-800/60"}`}
                    >
                      <span className={`block text-lg font-mono font-semibold leading-tight ${usage.assetIds.length ? "text-indigo-200" : "text-zinc-500"}`}>{usage.assetIds.length}</span>
                      <span className="block text-[0.6875rem] text-zinc-400">asset{usage.assetIds.length === 1 ? "" : "s"} use it</span>
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {t.active ? (
                        <>
                          <button type="button" onClick={() => openDesigner({ kind: "edit", template: t })} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">
                            <Pencil className="w-3.5 h-3.5 text-indigo-400" /> Edit
                          </button>
                          <button type="button" title="Duplicate" onClick={() => openDesigner({ kind: "copy", template: t })} className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label={`Duplicate ${t.name}`}>
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button type="button" title="Retire" onClick={() => setRetiring(t)} className="p-2 rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer" aria-label={`Retire ${t.name}`}>
                            <Archive className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : (
                        <button type="button" onClick={() => void restore(t)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-emerald-300 cursor-pointer">
                          <RotateCcw className="w-3.5 h-3.5" /> Restore
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
          </section>
        );
      })}

      {designer && <SheetDesignerModal key={designerKey} mode={designer} onClose={() => setDesigner(null)} onSaved={(t) => setViewId(t.id)} />}
      {viewId && !designer && (
        <TemplateViewModal
          key={viewId}
          templateId={viewId}
          onClose={() => setViewId(null)}
          onEdit={(t) => openDesigner({ kind: "edit", template: t })}
          onDuplicate={(t) => openDesigner({ kind: "copy", template: t })}
          onRetire={(t) => setRetiring(t)}
          onRestore={(t) => void restore(t)}
          onOpenAsset={(id) => {
            setViewId(null);
            onOpenAsset(id);
          }}
        />
      )}
      {taxonomyOpen && <TaxonomyModal onClose={() => setTaxonomyOpen(false)} />}
      {proceduresOpen && <ProceduresModal onClose={() => setProceduresOpen(false)} />}
      <ReasonModal
        open={retiring !== null}
        title={`Retire ${retiring?.name}?`}
        message="It's kept with all its revisions and records, but new runs can't pick it. You can restore it later."
        confirmLabel="Retire sheet"
        onClose={() => setRetiring(null)}
        onSubmit={(reason) => withToast(api.setTemplateActive(retiring!.id, false, reason), "Sheet retired")}
      />
    </div>
  );
}
