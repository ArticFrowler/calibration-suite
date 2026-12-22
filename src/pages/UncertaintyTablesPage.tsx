import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Pencil, Plus, RotateCcw, Archive, X } from "lucide-react";
import { Modal } from "../components/ui/Modal";
import { Field, TextInput, Toggle } from "../components/ui/Field";
import { AttachmentLink, FilePicker } from "../components/ui/FilePicker";
import { UncertaintyBudget, UncertaintyEntry } from "../types/metrology";
import { BudgetEditor } from "../components/BudgetEditor";
import { cpuSpecFor } from "../utils/budget";
import { useAssetViews } from "../data/hooks";
import { useConfirm } from "../components/ui/Confirm";
import { can } from "../data/permissions";
import * as api from "../data/api";
import { useDb, useToday } from "../data/hooks";
import { latestRecordFor, TableStatus, uncertaintyTableStatus } from "../data/views";
import { evaluateToleranceFormula, formatMetrologyNumber } from "../utils/metrologyMath";
import { addMonths } from "../utils/dates";
import { newId } from "../utils/ids";
import { withToast } from "../utils/notify";

/**
 * Uncertainty Tables (D11): each standard's CPU table, its status, and an editor. Saving makes a
 * new version; records keep pointing at the version they used.
 */

const BADGE: Record<TableStatus["status"], string> = {
  OK: "border-emerald-500/30 text-emerald-400",
  "Review due soon": "border-zinc-600 text-zinc-300",
  "Doesn't cover": "border-amber-500/40 text-amber-300",
  "Review due": "border-amber-500/40 text-amber-300",
  Recalibrated: "border-amber-500/40 text-amber-300",
  "Budget changed": "border-amber-500/40 text-amber-300",
  "Can't read": "border-rose-500/40 text-rose-300",
  "Missing table": "border-rose-500/40 text-rose-300",
  "Standard not usable": "border-rose-500/40 text-rose-300",
};

export function UncertaintyTablesPage({ initialAttention = false, initialEditId }: { initialAttention?: boolean; initialEditId?: string }) {
  const db = useDb();
  const today = useToday();
  const [onlyAttention, setOnlyAttention] = useState(initialAttention);
  const [editing, setEditing] = useState<string | null>(initialEditId ?? null);
  const [view, setView] = useState<"tables" | "budgets">("tables");
  const [budgetOpen, setBudgetOpen] = useState<{ budget?: UncertaintyBudget; standardId?: string; key: number } | null>(null);
  const [picking, setPicking] = useState(false);
  const [showRetiredBudgets, setShowRetiredBudgets] = useState(false);

  const rows = useMemo(
    () =>
      db.assets
        .filter((a) => a.isStandard && a.lifecycle === "Active")
        .map((a) => ({ asset: a, st: uncertaintyTableStatus(db, a.id, today) }))
        .sort((a, b) => a.asset.id.localeCompare(b.asset.id)),
    [db, today]
  );
  const attention = rows.filter((r) => r.st.status !== "OK" && r.st.status !== "Review due soon");
  const shown = onlyAttention ? attention : rows;

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 bg-zinc-900/70 p-1 rounded-lg border border-zinc-800/80">
          {(
            [
              ["tables", `Tables (${rows.length})`],
              ["budgets", `Budgets (${db.uncertaintyBudgets.filter((b) => b.active).length})`],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setView(id)} className={`px-3 py-1.5 rounded-md font-medium cursor-pointer ${view === id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}>
              {label}
            </button>
          ))}
        </div>
        <p className="flex-1 min-w-[18rem] text-zinc-400">
          {view === "tables"
            ? "Each standard's calibration process uncertainty (CPU), by function and range. Runs take CPU from here and lock it; MU adds the unit's resolution."
            : "Budgets work out a CPU from every contributor (standard, method, environment…), with GUM distributions and divisors. Send the result to the standard's table."}
        </p>
        {view === "tables" ? (
          <>
            <Toggle checked={onlyAttention} onChange={setOnlyAttention} label={`Needs attention (${attention.length})`} />
            <button type="button" onClick={() => setPicking(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> New table
            </button>
          </>
        ) : (
          <>
            <Toggle checked={showRetiredBudgets} onChange={setShowRetiredBudgets} label="Show retired" />
            <button type="button" onClick={() => setBudgetOpen({ key: Date.now() })} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> New budget
            </button>
          </>
        )}
      </div>
      {view === "budgets" && <BudgetsList showRetired={showRetiredBudgets} onOpen={(b) => setBudgetOpen({ budget: b, key: Date.now() })} />}
      {view === "tables" && (

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-x-auto">
        <table className="w-full">
          <thead className="bg-zinc-900/90 text-zinc-400 text-left">
            <tr>
              {["Standard", "Entries", "Version", "Effective", "Its last cal", "Review by", "Status", ""].map((h) => (
                <th key={h} className="px-3 py-2 font-medium whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70">
            {shown.map(({ asset, st }) => (
              <tr key={asset.id} className="align-top hover:bg-zinc-800/30">
                <td className="px-3 py-2">
                  <span className="font-mono text-indigo-400">{asset.id}</span> <span className="text-zinc-100">{asset.name}</span>
                  <span className="block text-zinc-500">
                    {asset.manufacturer} {asset.model}
                  </span>
                </td>
                <td className="px-3 py-2 font-mono text-zinc-300">{st.table?.entries.filter((e) => e.active).length ?? 0}</td>
                <td className="px-3 py-2 font-mono text-zinc-300">{st.table ? `v${st.table.tableVersion}` : "—"}</td>
                <td className="px-3 py-2 font-mono text-zinc-300">{st.table?.effectiveDate ?? "—"}</td>
                <td className="px-3 py-2 font-mono text-zinc-300">{latestRecordFor(db.records, asset.id)?.date ?? "—"}</td>
                <td className="px-3 py-2 font-mono text-zinc-300">{st.table?.reviewByDate ?? "—"}</td>
                <td className="px-3 py-2 max-w-md">
                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${BADGE[st.status]}`}>
                    {st.status === "OK" ? <CheckCircle2 className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />} {st.status}
                  </span>
                  {st.issues.map((i, k) => (
                    <p key={k} className="mt-1 text-zinc-400">
                      {i.text}
                    </p>
                  ))}
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => setEditing(asset.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
                  >
                    {st.table ? <Pencil className="w-3.5 h-3.5 text-indigo-400" /> : <Plus className="w-3.5 h-3.5 text-indigo-400" />} {st.table ? "Open" : "Make table"}
                  </button>
                </td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-zinc-500">
                  {rows.length ? "Nothing needs attention." : "No assets are marked as standards yet. Tick \"Reference standard\" on an asset."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      )}
      {editing && <TableEditor key={editing} standardId={editing} onClose={() => setEditing(null)} onOpenBudget={(b) => setBudgetOpen({ budget: b, key: Date.now() })} onNewBudget={(sid) => setBudgetOpen({ standardId: sid, key: Date.now() })} />}
      {budgetOpen && <BudgetEditor key={budgetOpen.key} budget={budgetOpen.budget} standardId={budgetOpen.standardId} onClose={() => setBudgetOpen(null)} />}
      {picking && (
        <PickStandard
          onClose={() => setPicking(false)}
          onPicked={(id) => {
            setPicking(false);
            setEditing(id);
          }}
        />
      )}
    </div>
  );
}

type EntryRow = UncertaintyEntry & { isNew?: boolean; file?: File };

function TableEditor({
  standardId,
  onClose,
  onOpenBudget,
  onNewBudget,
}: {
  standardId: string;
  onClose: () => void;
  onOpenBudget: (b: UncertaintyBudget) => void;
  onNewBudget: (standardId: string) => void;
}) {
  const db = useDb();
  const today = useToday();
  const std = db.assets.find((a) => a.id === standardId)!;
  const versions = db.uncertaintyTables.filter((t) => t.standardAssetId === standardId).sort((a, b) => b.tableVersion - a.tableVersion);
  const current = versions.find((t) => t.active);
  const [viewVersion, setViewVersion] = useState<number | null>(null);
  const [entries, setEntries] = useState<EntryRow[]>(() => current?.entries.map((e) => ({ ...e })) ?? []);
  const [effectiveDate, setEffectiveDate] = useState(today);
  const [reviewBy, setReviewBy] = useState(addMonths(today, std.intervalMonths || 12));
  const [note, setNote] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [saving, whileBusy] = useBusy();
  const status = uncertaintyTableStatus(db, standardId, today);

  // Function names used on sheets, offered in the Function box so entries match sheet sections.
  const functions = useMemo(() => [...new Set(db.templates.flatMap((t) => t.sections.map((s) => s.functionName)))].sort(), [db.templates]);

  const check = (e: EntryRow) => {
    if (!e.functionName.trim()) return "Function needed";
    if (!e.unit.trim()) return "Unit needed";
    if (!Number.isFinite(e.rangeLow) || !Number.isFinite(e.rangeHigh)) return "Range needed";
    if (!(e.k > 0)) return "k must be above 0";
    const top = Math.max(Math.abs(e.rangeLow), Math.abs(e.rangeHigh));
    const ev = evaluateToleranceFormula(e.cpuSpec, top, top, e.unit);
    return ev.error ? `CPU: ${ev.error}` : null;
  };
  const problems = entries.filter((e) => e.active).map(check).filter(Boolean);
  const changed = JSON.stringify(entries.map(({ isNew: _n, file, ...e }) => ({ ...e, file: file?.name }))) !== JSON.stringify(current?.entries ?? []);
  const patch = (id: string, p: Partial<EntryRow>) => setEntries((list) => list.map((e) => (e.id === id ? { ...e, ...p } : e)));

  const save = () =>
    whileBusy(async () => {
      if (saving || problems.length || !changed || (current && !note.trim())) return;
      const final: UncertaintyEntry[] = [];
      for (const e of entries) {
        const { isNew: _n, file, ...rest } = e;
        let attachmentId = rest.attachmentId;
        if (file) attachmentId = (await api.addAttachment({ type: "Uncertainty Table", id: standardId }, file, "Budget", `Source for ${rest.functionName}`)).id;
        final.push({ ...rest, attachmentId });
      }
      await withToast(api.saveUncertaintyTable(standardId, final, effectiveDate, reviewBy || undefined, note.trim() || undefined), `Saved as v${(current?.tableVersion ?? 0) + 1}`);
      onClose();
    });

  const old = viewVersion !== null ? versions.find((v) => v.tableVersion === viewVersion) : undefined;
  const cell = "w-full h-7 px-1.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-100";

  return (
    <Modal open onRequestClose={onClose} size="full" labelledBy="ut-title">
      <div className="px-6 py-3 bg-zinc-900 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div>
          <span className="font-mono text-indigo-400">{std.id}</span>
          <h2 id="ut-title" className="text-sm font-semibold text-zinc-100">
            Uncertainty table · {std.manufacturer} {std.model} {std.name}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={viewVersion ?? ""}
            onChange={(e) => setViewVersion(e.target.value ? Number(e.target.value) : null)}
            className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
            aria-label="Version"
          >
            <option value="">Editing next version (v{(current?.tableVersion ?? 0) + 1})</option>
            {versions.map((v) => (
              <option key={v.id} value={v.tableVersion}>
                View v{v.tableVersion}
                {v.active ? " (current)" : ""} — {v.effectiveDate}
              </option>
            ))}
          </select>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl border border-zinc-800 bg-zinc-900/40">
          <span className="text-zinc-400">Budgets behind this table:</span>
          {db.uncertaintyBudgets
            .filter((b) => b.active && b.standardAssetId === standardId)
            .map((b) => (
              <button key={b.id} type="button" onClick={() => onOpenBudget(b)} className="px-2 py-1 rounded-md bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 cursor-pointer">
                {b.id} · {b.name} (v{b.version})
              </button>
            ))}
          <button type="button" onClick={() => onNewBudget(standardId)} className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-dashed border-zinc-700 text-zinc-300 hover:text-zinc-100 hover:border-zinc-500 cursor-pointer">
            <Plus className="w-3 h-3" /> Work one out in a budget
          </button>
          <span className="text-zinc-500">Saving a budget with “send” adds a new table version with its CPU.</span>
        </div>
        {status.issues.length > 0 && !old && (
          <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-1">
            {status.issues.map((i, k) => (
              <p key={k} className="text-amber-100">
                <span className="font-medium text-amber-300">{i.kind}:</span> {i.text}
              </p>
            ))}
          </div>
        )}

        {old ? (
          <div className="space-y-2">
            <p className="text-zinc-400">
              v{old.tableVersion}, effective {old.effectiveDate}
              {old.reviewByDate && `, review by ${old.reviewByDate}`}
              {old.note && ` — ${old.note}`}. Read-only; records made with it keep pointing at it.
            </p>
            <EntryTable entries={old.entries} />
          </div>
        ) : (
          <>
            <datalist id="ut-functions">
              {functions.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">
                Function must match the sheet's section name (e.g. "DC Voltage"); CPU is written like a tolerance, e.g. <span className="font-mono text-amber-300">3.5ppm + 2.5µV</span>.
              </span>
              <Toggle checked={showInactive} onChange={setShowInactive} label="Show inactive" />
            </div>
            <div className="rounded-xl border border-zinc-800 overflow-x-auto">
              <table className="w-full min-w-[64rem]">
                <thead className="bg-zinc-900/90 text-zinc-400 text-left">
                  <tr>
                    <th className="px-2 py-2 font-medium">Function</th>
                    <th className="px-2 py-2 font-medium w-24 text-right">From</th>
                    <th className="px-2 py-2 font-medium w-24 text-right">To</th>
                    <th className="px-2 py-2 font-medium w-16">Unit</th>
                    <th className="px-2 py-2 font-medium w-44">CPU (expanded)</th>
                    <th className="px-2 py-2 font-medium w-12 text-right">k</th>
                    <th className="px-2 py-2 font-medium w-32 text-right" title="CPU worked out at the top of the range">
                      At top
                    </th>
                    <th className="px-2 py-2 font-medium">Source</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {entries
                    .filter((e) => showInactive || e.active)
                    .map((e) => {
                      const err = e.active ? check(e) : null;
                      const top = Math.max(Math.abs(e.rangeLow), Math.abs(e.rangeHigh));
                      const ev = evaluateToleranceFormula(e.cpuSpec, top, top, e.unit);
                      const att = db.attachments.find((a) => a.id === e.attachmentId);
                      return (
                        <tr key={e.id} className={e.active ? "" : "opacity-50"}>
                          <td className="px-2 py-1">
                            <input list="ut-functions" value={e.functionName} onChange={(x) => patch(e.id, { functionName: x.target.value })} className={cell} aria-label="Function" />
                            {e.withStandards?.length ? <span className="block text-[0.6875rem] text-sky-300">with {e.withStandards.join(", ")}</span> : null}
                          </td>
                          <td className="px-2 py-1">
                            <NumBox value={e.rangeLow} onChange={(n) => patch(e.id, { rangeLow: n })} className={`${cell} text-right font-mono`} />
                          </td>
                          <td className="px-2 py-1">
                            <NumBox value={e.rangeHigh} onChange={(n) => patch(e.id, { rangeHigh: n })} className={`${cell} text-right font-mono`} />
                          </td>
                          <td className="px-2 py-1">
                            <input value={e.unit} onChange={(x) => patch(e.id, { unit: x.target.value })} className={`${cell} font-mono`} aria-label="Unit" />
                          </td>
                          <td className="px-2 py-1">
                            {e.liveBudget && (
                              <span className="block mb-0.5 text-[0.75rem] text-sky-300" title="Worked out at each point from the budget snapshot and the run's inputs">
                                live from {e.liveBudget.id} v{e.liveBudget.version} ({(e.liveBudget.inputs ?? []).map((x) => x.name).join(", ")}); shown at defaults
                              </span>
                            )}
                            <input
                              value={e.cpuSpec}
                              readOnly={Boolean(e.liveBudget)}
                              onChange={(x) => patch(e.id, { cpuSpec: x.target.value })}
                              className={`${cell} font-mono ${err?.startsWith("CPU") ? "border-rose-500/70 text-rose-300" : "text-amber-300"}`}
                              aria-label="CPU"
                            />
                          </td>
                          <td className="px-2 py-1">
                            <NumBox value={e.k} onChange={(n) => patch(e.id, { k: n })} className={`${cell} text-right font-mono`} />
                          </td>
                          <td className="px-2 py-1 text-right font-mono text-zinc-300" title={err ?? undefined}>
                            {err ? <span className="text-rose-400 font-sans">{err}</span> : `±${formatMetrologyNumber(ev.value, 3)} ${e.unit}`}
                          </td>
                          <td className="px-2 py-1">
                            <div className="flex items-center gap-1.5">
                              <input value={e.source} placeholder="e.g. cert APX-26-01177" onChange={(x) => patch(e.id, { source: x.target.value })} className={cell} aria-label="Source" />
                              {e.file ? (
                                <span className="shrink-0 max-w-[9rem] truncate text-indigo-300" title={e.file.name}>
                                  {e.file.name}
                                </span>
                              ) : att ? (
                                <span className="shrink-0 max-w-[9rem]">
                                  <AttachmentLink attachment={att} />
                                </span>
                              ) : (
                                <span className="shrink-0">
                                  <FilePicker compact label="File" hint="" accept=".pdf,.xlsx,.xls,image/*" onFiles={(f) => patch(e.id, { file: f[0] })} />
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-2 py-1 text-right">
                            {e.isNew ? (
                              <button type="button" onClick={() => setEntries((l) => l.filter((x) => x.id !== e.id))} className="p-1 text-zinc-500 hover:text-rose-300 cursor-pointer" aria-label="Remove">
                                <X className="w-3.5 h-3.5" />
                              </button>
                            ) : e.active ? (
                              <button type="button" title="Mark inactive" onClick={() => patch(e.id, { active: false })} className="p-1 text-zinc-500 hover:text-rose-300 cursor-pointer" aria-label="Mark inactive">
                                <Archive className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button type="button" title="Make active" onClick={() => patch(e.id, { active: true })} className="p-1 text-emerald-300 cursor-pointer" aria-label="Make active">
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  {entries.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-3 py-6 text-center text-zinc-500">
                        No entries yet. Add one for each function and range the standard is used for.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <button
              type="button"
              onClick={() => {
                const last = entries[entries.length - 1];
                setEntries((l) => [
                  ...l,
                  { id: newId("UTE"), functionName: last?.functionName ?? "", rangeLow: 0, rangeHigh: 0, unit: last?.unit ?? "", cpuSpec: "", k: 2, source: last?.source ?? "", active: true, isNew: true },
                ]);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-indigo-400" /> Add entry
            </button>

            <div className="grid grid-cols-1 md:grid-cols-[10rem_10rem_minmax(0,1fr)] gap-4 pt-2">
              <Field label="Effective from">
                <TextInput type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} className="font-mono" />
              </Field>
              <Field label="Review by" hint={`Default: effective + the standard's ${std.intervalMonths}-month interval`}>
                <TextInput type="date" value={reviewBy} onChange={(e) => setReviewBy(e.target.value)} className="font-mono" />
              </Field>
              <Field label={current ? "What changed in this version?" : "Note"} required={Boolean(current)}>
                <TextInput value={note} placeholder={current ? "e.g. Updated from cert APX-26-02210" : "Optional"} onChange={(e) => setNote(e.target.value)} />
              </Field>
            </div>
          </>
        )}
      </div>

      {!old && (
        <div className="px-6 py-3 border-t border-zinc-800 flex items-center justify-between gap-3 text-xs">
          <span className={problems.length ? "text-rose-300" : "text-zinc-500"}>
            {problems.length
              ? `${problems.length} entr${problems.length === 1 ? "y needs" : "ies need"} fixing: ${problems[0]}`
              : !changed
                ? "No changes yet."
                : current && !note.trim()
                  ? "Say what changed to save a new version."
                  : current ? `Saves as v${current.tableVersion + 1}; v${current.tableVersion} is kept as history.` : "Saves as v1."}
          </span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || problems.length > 0 || !changed || (Boolean(current) && !note.trim())}
              onClick={() => void save()}
              className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
            >
              Save as v{(current?.tableVersion ?? 0) + 1}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function EntryTable({ entries }: { entries: UncertaintyEntry[] }) {
  return (
    <div className="rounded-xl border border-zinc-800 divide-y divide-zinc-800/70">
      {entries.map((e) => (
        <div key={e.id} className={`grid grid-cols-12 gap-2 px-4 py-2 ${e.active ? "text-zinc-200" : "text-zinc-500 line-through"}`}>
          <div className="col-span-3">
            {e.functionName}
            {e.withStandards?.length ? <span className="text-sky-300"> (with {e.withStandards.join(", ")})</span> : null}
          </div>
          <div className="col-span-3 font-mono">
            {e.rangeLow} – {e.rangeHigh} {e.unit}
          </div>
          <div className="col-span-3 font-mono text-indigo-300">
            {e.cpuSpec}
            {e.liveBudget && <span className="block font-sans text-[0.75rem] text-sky-300">live from {e.liveBudget.id}: worked out at each point ({(e.liveBudget.inputs ?? []).map((x) => x.name).join(", ")})</span>}
          </div>
          <div className="col-span-1 font-mono">k={e.k}</div>
          <div className="col-span-2 text-zinc-400">{e.source}</div>
        </div>
      ))}
    </div>
  );
}

/** Number box that keeps partial typing ("-", "0."). */
function NumBox({ value, onChange, className }: { value: number; onChange: (n: number) => void; className?: string }) {
  const [text, setText] = useState(String(value));
  return (
    <input
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isFinite(n)) onChange(n);
      }}
      className={className}
    />
  );
}

/** Every budget, with its standard, scope and current result. */
function BudgetsList({ showRetired, onOpen }: { showRetired: boolean; onOpen: (b: UncertaintyBudget) => void }) {
  const db = useDb();
  const confirm = useConfirm();
  const canEdit = can(db, "library");
  /** Retire a budget (kept, hidden; its table entry stays until the table is changed) or bring it back. */
  const toggle = async (b: UncertaintyBudget) => {
    if (b.active && !(await confirm({ title: `Retire ${b.id} ${b.name}?`, message: "It's hidden from the list and can't be sent to a table. Entries already in a table stay until the table is changed. Show retired to bring it back.", confirmLabel: "Retire", danger: true })))
      return;
    await withToast(api.setBudgetActive(b.id, !b.active), b.active ? "Budget retired" : "Budget is active again").catch(() => {});
  };
  const list = db.uncertaintyBudgets.filter((b) => showRetired || b.active).sort((a, b) => a.id.localeCompare(b.id));
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-x-auto">
      <table className="w-full">
        <thead className="bg-zinc-900/90 text-zinc-400 text-left">
          <tr>
            {["Budget", "Standard", "Function and range", "Contributors", "CPU", "In its table", "Updated", ""].map((h) => (
              <th key={h} className="px-3 py-2 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800/70">
          {list.map((b) => {
            let spec = "—";
            let k = "";
            try {
              const r = cpuSpecFor(b);
              spec = r.low.errors.length ? "needs fixing" : r.spec;
              k = r.k.toFixed(2);
            } catch {
              spec = "needs fixing";
            }
            const std = db.assets.find((a) => a.id === b.standardAssetId);
            const table = db.uncertaintyTables.find((t) => t.active && t.standardAssetId === b.standardAssetId);
            const entry = table?.entries.find((e) => e.budgetId === b.id && e.active);
            const stale = entry && (entry.cpuSpec !== spec || !entry.source.includes(`v${b.version}`));
            return (
              <tr key={b.id} onClick={() => onOpen(b)} className={`cursor-pointer hover:bg-zinc-800/30 ${b.active ? "" : "opacity-60"}`}>
                <td className="px-3 py-2">
                  <span className="font-mono text-indigo-400">{b.id}</span> <span className="text-zinc-100">{b.name}</span>
                  <span className="ml-1.5 font-mono text-zinc-500">v{b.version}</span>
                </td>
                <td className="px-3 py-2 text-zinc-300">
                  {std ? `${std.id} ${std.manufacturer} ${std.model}` : <span className="text-zinc-500">not tied to one</span>}
                  {b.withStandardIds?.length ? <span className="block text-zinc-400">used with {b.withStandardIds.join(", ")}</span> : null}
                </td>
                <td className="px-3 py-2 text-zinc-300">
                  {b.functionName || "—"} · {b.rangeLow}–{b.rangeHigh} {b.unit}
                </td>
                <td className="px-3 py-2 font-mono text-zinc-300 whitespace-nowrap">
                  {b.contributors.filter((c) => c.active !== false).length}
                  {(() => {
                    const n = b.contributors.filter((c) => c.active !== false && c.basis === "Placeholder").length;
                    return n ? <span className="ml-1.5 font-sans text-rose-300" title="Lines still to replace with your own data">{n} placeholder{n === 1 ? "" : "s"}</span> : null;
                  })()}
                </td>
                <td className="px-3 py-2 font-mono text-indigo-200 whitespace-nowrap">
                  {spec}
                  {k && <span className="text-zinc-500"> k={k}</span>}
                </td>
                <td className="px-3 py-2">
                  {!b.standardAssetId ? (
                    <span className="text-zinc-500">—</span>
                  ) : entry ? (
                    stale ? <span className="text-amber-300">Out of date: send again</span> : <span className="text-emerald-300">Up to date</span>
                  ) : (
                    <span className="text-zinc-400">Not sent yet</span>
                  )}
                </td>
                <td className="px-3 py-2 font-mono text-zinc-400">{b.updatedAt.slice(0, 10)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  {canEdit && (
                    <button
                      type="button"
                      aria-label={b.active ? `Retire ${b.id}` : `Bring back ${b.id}`}
                      title={b.active ? "Retire" : "Make active again"}
                      onClick={(e) => {
                        e.stopPropagation();
                        void toggle(b);
                      }}
                      className="p-1.5 mr-2 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                    >
                      {b.active ? <Archive className="w-3.5 h-3.5" /> : <RotateCcw className="w-3.5 h-3.5" />}
                    </button>
                  )}
                  <span className="text-indigo-300">Open →</span>
                </td>
              </tr>
            );
          })}
          {list.length === 0 && (
            <tr>
              <td colSpan={8} className="px-3 py-8 text-center text-zinc-500">
                No budgets yet. Use New budget to work one out.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Picks the asset a new table is for; one that isn't marked as a standard can be marked here. */
function PickStandard({ onClose, onPicked }: { onClose: () => void; onPicked: (id: string) => void }) {
  const db = useDb();
  const assets = useAssetViews();
  const confirm = useConfirm();
  const [q, setQ] = useState("");
  const hasTable = new Set(db.uncertaintyTables.filter((t) => t.active).map((t) => t.standardAssetId));
  const list = assets
    .filter((a) => a.lifecycle === "Active" && !hasTable.has(a.id))
    .filter((a) => !q.trim() || `${a.id} ${a.name} ${a.manufacturer} ${a.model}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => Number(b.isStandard) - Number(a.isStandard) || a.id.localeCompare(b.id))
    .slice(0, 60);
  const pick = async (id: string, isStandard: boolean) => {
    if (!isStandard) {
      if (!(await confirm({ title: `Mark ${id} as a reference standard?`, message: "Only standards carry uncertainty tables. It will then be offered as a standard in calibration runs.", confirmLabel: "Mark as standard" }))) return;
      try {
        await withToast(api.updateAsset(id, { isStandard: true }), `${id} is now a standard`);
      } catch {
        return;
      }
    }
    onPicked(id);
  };
  return (
    <Modal open onRequestClose={onClose} size="md" labelledBy="pick-std-title">
      <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between text-xs">
        <h2 id="pick-std-title" className="text-base font-semibold text-zinc-100">
          New uncertainty table: which standard?
        </h2>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-6 space-y-3 text-xs overflow-y-auto">
        <TextInput autoFocus aria-label="Find an asset" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find by ID, name, make or model" />
        <div className="rounded-xl border border-zinc-800 divide-y divide-zinc-800/70 max-h-[55vh] overflow-y-auto">
          {list.map((a) => (
            <button key={a.id} type="button" onClick={() => void pick(a.id, a.isStandard)} className="w-full text-left px-3 py-2 flex items-center gap-3 hover:bg-zinc-800/50 cursor-pointer">
              <span className="font-mono text-indigo-300 w-20">{a.id}</span>
              <span className="flex-1 text-zinc-100">
                {a.name} <span className="text-zinc-500">{a.manufacturer} {a.model}</span>
              </span>
              {a.isStandard ? <span className="text-emerald-300">standard</span> : <span className="text-zinc-500">not a standard yet</span>}
            </button>
          ))}
          {list.length === 0 && <p className="px-3 py-6 text-center text-zinc-500">Nothing matches, or every standard already has a table.</p>}
        </div>
      </div>
    </Modal>
  );
}
