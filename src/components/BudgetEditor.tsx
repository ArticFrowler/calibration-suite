import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Calculator, Lightbulb, Plus, Save, Send, Trash2, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { useConfirm } from "./ui/Confirm";
import { useAssetViews, useDb } from "../data/hooks";
import * as api from "../data/api";
import { BudgetContributor, BudgetInput, ContributorBasis, ContributorInput, Distribution, UncertaintyBudget } from "../types/metrology";
import { isUutLine, basisCounts, resolveInputs, threadFromText, BUDGET_PRESETS, cpuSpecFor, DISTRIBUTIONS, divisorFor, evaluateBudget, lineCheck, recommend, readingsStats, unitFactor, vswrToGamma } from "../utils/budget";
import { formatMetrologyNumber, plainNumber } from "../utils/metrologyMath";
import { archetypeFor } from "../utils/catalog";
import { latestRecordFor } from "../data/views";
import { newId } from "../utils/ids";
import { withToast } from "../utils/notify";

/**
 * Builds an uncertainty budget: each contributor with its value, distribution and divisor,
 * combined by root-sum-square, Welch–Satterthwaite dof and k for ~95 %. The result (CPU) can be
 * sent to the standard's uncertainty table, where runs pick it up.
 */

const INPUTS: { value: ContributorInput; label: string }[] = [
  { value: "spec", label: "Limit / value" },
  { value: "percent", label: "% of reading" },
  { value: "readings", label: "Readings (Type A)" },
  { value: "mismatch", label: "RF mismatch (|Γ|)" },
  { value: "thermal", label: "Thermal (L·α·ΔT)" },
  { value: "formula", label: "Formula of inputs" },
];
const CATEGORIES = ["Standard", "Method", "Environment", "Operator", "Fixture"];
const UNITS = ["V", "mV", "A", "mA", "Ω", "Hz", "in", "mm", "µm", "psi", "kPa", "bar", "N·m", "lbf·in", "°C", "dB", "%"];
const ARCH_PRESET: Record<string, string> = {
  Dimensional: "dimensional",
  "RF & Microwave": "rf",
  "Electrical / Multifunction": "dcv",
  "Pressure / Pneumatic": "pressure",
  "Mechanical / Torque": "torque",
};

const BASES: { value: ContributorBasis; hint: string; cls: string }[] = [
  { value: "Sourced", hint: "Taken from a published source: a certificate, spec sheet or standard", cls: "border-emerald-500/50 bg-emerald-500/10 text-emerald-200" },
  { value: "User", hint: "The lab's own setting or measurement", cls: "border-sky-500/50 bg-sky-500/10 text-sky-200" },
  { value: "Assumption", hint: "A reasonable starting value, not sourced: check it", cls: "border-amber-500/50 bg-amber-500/10 text-amber-200" },
  { value: "Placeholder", hint: "Replace with your own measured data before relying on the budget", cls: "border-rose-500/50 bg-rose-500/10 text-rose-200" },
];
const basisCls = (b?: ContributorBasis) => BASES.find((x) => x.value === b)?.cls ?? "border-zinc-800 bg-zinc-950 text-zinc-400";
const LENGTH_UNITS = new Set(["in", "mm", "µm", "µin", "m", "cm", "nm", "mil", "ft"]);

const fmt = (v: number | undefined, sig = 3) => (v === undefined || !Number.isFinite(v) ? "—" : formatMetrologyNumber(v, sig));

export function BudgetEditor({ budget, standardId, onClose }: { budget?: UncertaintyBudget; standardId?: string; onClose: () => void }) {
  const db = useDb();
  const assets = useAssetViews();
  const confirm = useConfirm();
  const standards = assets.filter((a) => a.isStandard && (a.lifecycle === "Active" || a.id === budget?.standardAssetId));
  // Budgets are CPU only: lines about the unit under test (older budgets) are dropped; the
  // datasheet's "Unit MU" covers them now.
  const droppedUut = budget?.contributors.filter((c) => isUutLine(c)) ?? [];
  const [d, setD] = useState<api.BudgetDraft>(() =>
    budget
      ? { ...budget, contributors: budget.contributors.filter((c) => !isUutLine(c)) }
      : {
          name: "",
          standardAssetId: standardId,
          functionName: "",
          rangeLow: 0,
          rangeHigh: 10,
          unit: "V",
          kMode: "veff",
          fixedK: 2,
          contributors: [],
          note: "",
        }
  );
  const [opened] = useState(() => JSON.stringify(d));
  const dirty = JSON.stringify(d) !== opened;
  const [evalAt, setEvalAt] = useState<string>("");
  const [busy, whileBusy] = useBusy();
  const std = assets.find((a) => a.id === d.standardAssetId);
  const others = (d.withStandardIds ?? []).map((id) => assets.find((a) => a.id === id)).filter((a): a is NonNullable<typeof a> => Boolean(a));
  const set = (patch: Partial<api.BudgetDraft>) => setD((x) => ({ ...x, ...patch }));
  const setC = (id: string, patch: Partial<BudgetContributor>) => set({ contributors: d.contributors.map((c) => (c.id === id ? { ...c, ...patch } : c)) });

  const asBudget = d as UncertaintyBudget;
  const result = useMemo(() => {
    try {
      return cpuSpecFor({ ...asBudget, version: budget?.version ?? 1 });
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d]);
  const at = evalAt.trim() !== "" && Number.isFinite(Number(evalAt)) ? Number(evalAt) : undefined;
  // Values to try a modular budget with (as a run would give them), e.g. TPI 32.
  const [tryInputs, setTryInputs] = useState<Record<string, string>>({});
  const given = Object.fromEntries(Object.entries(tryInputs).filter(([, v]) => v.trim() && Number.isFinite(Number(v))).map(([k, v]) => [k, Number(v)]));
  const tryDesignation = tryInputs.__thread ? threadFromText(tryInputs.__thread) : null;
  const givenAll = { ...(tryDesignation ?? {}), ...given };
  const atResult = at !== undefined || Object.keys(givenAll).length ? evaluateBudget(asBudget, at ?? d.rangeHigh, givenAll) : undefined;
  const shown = atResult ?? result?.high;
  const byId = new Map(shown?.rows.map((r) => [r.id, r]));

  // Function names the sheets use, so the table entry lines up with the run's sections.
  const functionNames = useMemo(() => [...new Set(db.templates.flatMap((t) => t.sections.map((s) => s.functionName.trim())).filter(Boolean))].sort(), [db.templates]);
  const suggestedPreset = std ? ARCH_PRESET[archetypeFor(db.taxonomy.find((t) => t.id === std.typeId)?.name ?? "", db.taxonomy.flatMap((t) => t.subtypes).find((s) => s.id === std.subtypeId)?.name ?? "")] : undefined;

  const addRow = (row: Partial<BudgetContributor>) =>
    set({
      contributors: [
        ...d.contributors,
        { id: newId("bc"), name: "", category: "Standard", input: "spec", distribution: "rectangular", ...row } as BudgetContributor,
      ],
    });
  const loadPreset = async (id: string) => {
    const p = BUDGET_PRESETS.find((x) => x.id === id);
    if (!p) return;
    if (d.contributors.length && !(await confirm({ title: "Replace the contributors?", message: `The ${d.contributors.length} contributors here will be replaced by the ${p.label} list.`, confirmLabel: "Replace", danger: true }))) return;
    set({ unit: p.unit, displayUnit: p.id === "dimensional" ? "µin" : d.displayUnit, note: d.note || p.note, contributors: p.rows.map((r) => ({ id: newId("bc"), name: "", category: "", input: "spec", distribution: "rectangular", ...r }) as BudgetContributor) });
  };

  const copyFrom = async (id: string) => {
    const src = db.uncertaintyBudgets.find((x) => x.id === id);
    if (!src) return;
    if (d.contributors.length && !(await confirm({ title: "Replace the contributors?", message: `The ${d.contributors.length} contributors here will be replaced by the ${src.contributors.length} from ${src.id}.`, confirmLabel: "Replace", danger: true }))) return;
    set({
      unit: src.unit,
      displayUnit: d.displayUnit ?? src.displayUnit,
      kMode: src.kMode,
      fixedK: src.fixedK,
      method: d.method || src.method,
      documents: d.documents || src.documents,
      contributors: src.contributors.map((c) => ({ ...c, id: newId("bc") })),
      inputs: src.inputs ? structuredClone(src.inputs) : d.inputs,
    });
  };

  // Suggestions from each standard in the budget: its resolution and its last certificate's uncertainty.
  const stdSuggestions: { label: string; row: Partial<BudgetContributor> }[] = [];
  for (const sa of [std, ...others].filter((x): x is NonNullable<typeof x> => Boolean(x))) {
    if (sa.resolution) {
      stdSuggestions.push({
        label: `${sa.id} resolution: ${plainNumber(sa.resolution.value)} ${sa.resolution.unit}`,
        row: { name: `${sa.id} resolution`, category: "Standard", input: "spec", value: plainNumber(sa.resolution.value / 2), unit: sa.resolution.unit, distribution: "rectangular", note: "Half the resolution step" },
      });
    }
    const last = latestRecordFor(db.records, sa.id);
    if (last) {
      const pts = last.testPoints.filter((p) => p.mu !== undefined && (!d.functionName || p.sectionName.toLowerCase() === d.functionName.toLowerCase() || others.length > 0));
      const worst = [...pts].sort((x, y) => (y.mu ?? 0) - (x.mu ?? 0))[0];
      if (worst)
        stdSuggestions.push({
          label: `${sa.id} certificate ${last.certNumber}: ±${fmt(worst.mu)} ${worst.unit} (largest, ${worst.sectionName})`,
          row: { name: `${sa.id} certificate uncertainty (${last.certNumber})`, category: "Standard", input: "spec", value: plainNumber(worst.mu!), unit: worst.unit, distribution: "normal", k: worst.k ?? 2 },
        });
    }
  }
  const comboLabel = [d.standardAssetId, ...(d.withStandardIds ?? [])].filter(Boolean).join(" + ");

  const save = (andSend = false) =>
    whileBusy(async () => {
      if (busy) return;
      const saved = await withToast(api.saveBudget(d), `Budget saved${budget ? ` (v${budget.version + 1})` : ""}`);
      if (andSend && result) await withToast(api.sendBudgetToTable(saved.id, result.spec, result.k), `CPU sent to ${saved.standardAssetId}'s table`);
      onClose();
    });
  const requestClose = async () => {
    if (dirty && !(await confirm({ title: "Discard changes to this budget?", message: "What you've changed will be lost.", confirmLabel: "Discard", danger: true }))) return;
    onClose();
  };

  const cell = "h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600";
  // Results can be shown in a smaller unit than the budget is kept in (µin for a budget in inches).
  const showF = d.displayUnit && d.unit !== "%" ? unitFactor(d.unit, d.displayUnit) : null;
  const dispUnit = showF ? d.displayUnit! : d.unit;
  const sh = (v: number | undefined) => (v === undefined ? undefined : v * (showF ?? 1));
  const unitLabel = d.unit === "%" ? "% rdg" : dispUnit;
  const counts = basisCounts(d);
  const check = useMemo(() => {
    try {
      return d.unit === "%" ? [] : lineCheck({ ...asBudget, version: 1 });
    } catch {
      return [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d]);
  const isLength = LENGTH_UNITS.has(d.unit);
  const perUnit = (slope: number) => (showF ? `${fmt(slope * showF)} ${dispUnit}/${d.unit}` : `${fmt(slope)} ${d.unit}/${d.unit}`);
  const toMetric = (v: number, fromUnit: string, to: string) => {
    const f = unitFactor(fromUnit, to);
    return f === null ? undefined : v * f;
  };
  const cpuShare = (id: string) => byId.get(id)?.share;

  return (
    <Modal open onRequestClose={requestClose} size="full" labelledBy="budget-title">
      <div className="px-6 py-3 border-b border-zinc-800 flex items-center gap-3 text-xs">
        <Calculator className="w-5 h-5 text-indigo-400" />
        <div className="flex-1 min-w-0">
          <h2 id="budget-title" className="text-sm font-semibold text-zinc-100">
            {budget ? `${budget.id} · ${budget.name}` : "New uncertainty budget"}
            {budget && <span className="ml-2 font-normal font-mono text-zinc-500">v{budget.version}{dirty ? ` → v${budget.version + 1}` : ""}</span>}
          </h2>
          <p className="text-zinc-500">
            The calibration process uncertainty (CPU) only: the standards, method, environment and operator, combined by root-sum-square. It goes into the standard's table. The unit under test's
            side (resolution, how it's read, its own factors) is set on each datasheet section ("Unit MU"), and runs add it to give MU.
          </p>
        </div>
        <button type="button" onClick={() => void requestClose()} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-5 text-xs">
        {droppedUut.length > 0 && (
          <p className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-200">
            {droppedUut.length} unit-under-test line{droppedUut.length === 1 ? " was" : "s were"} taken out ({droppedUut.map((c) => c.name).join(", ")}): they never counted toward the CPU, and the
            datasheet's "Unit MU" covers them now. Saving keeps them out.
          </p>
        )}
        {/* What the budget covers */}
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3 items-end">
          <label className="space-y-1 col-span-2">
            <span className="block text-zinc-400">Name *</span>
            <input aria-label="Budget name" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. 5730A DC Voltage 0–11 V" className={`${cell} w-full`} />
          </label>
          <label className="space-y-1 col-span-2">
            <span className="block text-zinc-400">For standard</span>
            <select aria-label="Standard" value={d.standardAssetId ?? ""} onChange={(e) => set({ standardAssetId: e.target.value || undefined })} className={`${cell} w-full`}>
              <option value="">Not tied to a standard yet</option>
              {standards.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.id} — {a.manufacturer} {a.model} {a.name}
                </option>
              ))}
            </select>
          </label>
          <div className="space-y-1 col-span-2 md:col-span-4 xl:col-span-8">
            <span className="block text-zinc-400" title="Standards used together in this measurement, e.g. a super micrometer set with gauge blocks. The CPU applies when a run's function uses exactly this set.">
              Used together with
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {(d.withStandardIds ?? []).map((id) => (
                <span key={id} className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-zinc-700 bg-zinc-900 font-mono text-zinc-100">
                  {id}
                  <button type="button" aria-label={`Remove ${id}`} onClick={() => set({ withStandardIds: (d.withStandardIds ?? []).filter((x) => x !== id) })} className="text-zinc-500 hover:text-rose-300 cursor-pointer">
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <select
                aria-label="Add a standard used together"
                value=""
                disabled={!d.standardAssetId}
                onChange={(e) => e.target.value && set({ withStandardIds: [...(d.withStandardIds ?? []), e.target.value] })}
                className={`${cell} h-7 disabled:opacity-50`}
              >
                <option value="">{d.standardAssetId ? "+ standard used with it" : "Pick the main standard first"}</option>
                {standards
                  .filter((a) => a.id !== d.standardAssetId && !(d.withStandardIds ?? []).includes(a.id))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.id} — {a.manufacturer} {a.model} {a.name}
                    </option>
                  ))}
              </select>
              <span className="text-zinc-500">{(d.withStandardIds ?? []).length ? `This CPU is for ${comboLabel} used together.` : "Alone: the CPU is for this standard by itself."}</span>
            </div>
          </div>
          <label className="space-y-1">
            <span className="block text-zinc-400">Function</span>
            <input aria-label="Function" list="budget-functions" value={d.functionName} onChange={(e) => set({ functionName: e.target.value })} placeholder="DC Voltage" className={`${cell} w-full`} />
            <datalist id="budget-functions">
              {functionNames.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </label>
          <label className="space-y-1">
            <span className="block text-zinc-400">Range low</span>
            <input aria-label="Range low" inputMode="decimal" value={String(d.rangeLow)} onChange={(e) => Number.isFinite(Number(e.target.value)) && set({ rangeLow: Number(e.target.value) })} className={`${cell} w-full font-mono text-right`} />
          </label>
          <label className="space-y-1">
            <span className="block text-zinc-400">Range high</span>
            <input aria-label="Range high" inputMode="decimal" value={String(d.rangeHigh)} onChange={(e) => Number.isFinite(Number(e.target.value)) && set({ rangeHigh: Number(e.target.value) })} className={`${cell} w-full font-mono text-right`} />
          </label>
          <label className="space-y-1">
            <span className="block text-zinc-400" title='Everything is combined in this unit. "%" makes a relative budget (RF, torque).'>
              Unit
            </span>
            <input aria-label="Budget unit" list="budget-units" value={d.unit} onChange={(e) => set({ unit: e.target.value })} className={`${cell} w-full font-mono`} />
            <datalist id="budget-units">
              {UNITS.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
          </label>
          <label className="space-y-1">
            <span className="block text-zinc-400" title="Show results in a smaller unit, e.g. µin for a budget kept in inches. The table entry stays in the budget's unit.">
              Show in
            </span>
            <input aria-label="Show results in" list="budget-units-show" value={d.displayUnit ?? ""} placeholder={d.unit} onChange={(e) => set({ displayUnit: e.target.value.trim() || undefined })} className={`${cell} w-full font-mono`} />
            <datalist id="budget-units-show">
              {["µin", "µm", "nm", "mm", "mV", "µV", "mA", "µA", "kPa", "Pa"].map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
            {d.displayUnit && d.unit !== "%" && !showF && <span className="block text-rose-300">Can't convert {d.unit} to {d.displayUnit}</span>}
          </label>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="block text-zinc-400">How it's measured</span>
            <textarea aria-label="How it's measured" rows={3} value={d.method ?? ""} onChange={(e) => set({ method: e.target.value })} placeholder="The setup, what L is, what's corrected and what's left out of the budget" className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600" />
          </label>
          <label className="space-y-1">
            <span className="block text-zinc-400">Governing documents</span>
            <textarea aria-label="Governing documents" rows={3} value={d.documents ?? ""} onChange={(e) => set({ documents: e.target.value })} placeholder="e.g. GUM JCGM 100:2008, ASME B89.7.3.2, your procedure" className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600" />
          </label>
        </div>

        <InputsEditor
          inputs={d.inputs ?? []}
          onChange={(inputs) => set({ inputs: inputs.length ? inputs : undefined })}
          resolved={resolveInputs(d.inputs, at ?? d.rangeHigh, givenAll)}
          tryInputs={tryInputs}
          setTryInputs={setTryInputs}
          cell={cell}
        />

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-zinc-400">Start from:</span>
          {BUDGET_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => void loadPreset(p.id)}
              title={p.note}
              className={`px-2.5 py-1 rounded-lg border cursor-pointer ${suggestedPreset === p.id ? "border-indigo-500/60 bg-indigo-500/10 text-indigo-200" : "border-zinc-700 text-zinc-300 hover:border-zinc-500"}`}
            >
              {p.label}
              {suggestedPreset === p.id && " · suits this standard"}
            </button>
          ))}
          <select aria-label="Copy from a budget" value="" onChange={(e) => e.target.value && void copyFrom(e.target.value)} className={`${cell} h-7`}>
            <option value="">or copy a budget…</option>
            {db.uncertaintyBudgets
              .filter((x) => x.id !== budget?.id && x.active)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.id} · {x.name}
                </option>
              ))}
          </select>
        </div>
        {stdSuggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-sky-500/5 border border-sky-500/25">
            <Lightbulb className="w-3.5 h-3.5 text-sky-300" />
            <span className="text-sky-200">From the standards:</span>
            {stdSuggestions.map((s) => (
              <button key={s.label} type="button" onClick={() => addRow(s.row)} className="px-2 py-1 rounded-md bg-sky-500/10 hover:bg-sky-500/20 text-sky-100 cursor-pointer">
                + {s.label}
              </button>
            ))}
          </div>
        )}

        {/* Contributors */}
        <div className="rounded-xl border border-zinc-800 overflow-x-auto">
          <table className="w-full min-w-[86rem]">
            <thead className="bg-zinc-900/80 text-[0.75rem] text-zinc-400 text-left">
              <tr>
                <th className="w-16" />
                <th className="px-2 py-2 font-medium min-w-[16rem] w-[22rem]">Contributor</th>
                <th className="px-2 py-2 font-medium w-32">Category</th>
                <th className="px-2 py-2 font-medium w-36" title="Where the value comes from">
                  Basis
                </th>
                <th className="px-2 py-2 font-medium w-36">Given as</th>
                <th className="px-2 py-2 font-medium">Value</th>
                <th className="px-2 py-2 font-medium w-32">Distribution</th>
                <th className="px-2 py-2 font-medium w-20 text-right" title="What the value is divided by to get a standard uncertainty">
                  Divisor
                </th>
                <th className="px-2 py-2 font-medium w-16 text-right" title="Sensitivity coefficient">
                  c
                </th>
                <th className="px-2 py-2 font-medium w-14 text-right" title="Degrees of freedom (blank = ∞)">
                  ν
                </th>
                <th className="px-2 py-2 font-medium w-24 text-right">u ({unitLabel})</th>
                <th className="px-2 py-2 font-medium w-32">Share</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {d.contributors.map((c, i) => {
                const r = byId.get(c.id);
                const rec = recommend(c);
                const off = rec.distribution !== c.distribution || (rec.k !== undefined && c.distribution === "normal" && (c.k ?? 2) !== rec.k && rec.k === 1);
                const share = cpuShare(c.id);
                const stats = c.input === "readings" ? readingsStats(c.readings ?? "") : null;
                return (
                  <tr key={c.id} className="align-top">
                    <td className="px-1 py-1.5 whitespace-nowrap">
                      <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => set({ contributors: swap(d.contributors, i, i - 1) })} className="p-1 text-zinc-600 hover:text-zinc-200 disabled:opacity-30 cursor-pointer">
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button type="button" aria-label="Move down" disabled={i === d.contributors.length - 1} onClick={() => set({ contributors: swap(d.contributors, i, i + 1) })} className="p-1 text-zinc-600 hover:text-zinc-200 disabled:opacity-30 cursor-pointer">
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <button type="button" aria-label="Remove contributor" onClick={() => set({ contributors: d.contributors.filter((x) => x.id !== c.id) })} className="p-1 text-zinc-600 hover:text-rose-400 cursor-pointer">
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </td>
                    <td className="px-2 py-1.5 space-y-1">
                      <input aria-label="Contributor name" value={c.name} placeholder="e.g. Gauge block certificate" onChange={(e) => setC(c.id, { name: e.target.value })} className={`${cell} w-full`} />
                      {off && (
                        <button
                          type="button"
                          onClick={() => setC(c.id, { distribution: rec.distribution, k: rec.k ?? c.k, ...(rec.input && rec.input !== c.input && c.input === "spec" ? {} : {}) })}
                          title={rec.why}
                          className="flex items-start gap-1 text-left text-[0.75rem] text-amber-300 hover:text-amber-200 cursor-pointer"
                        >
                          <Lightbulb className="w-3 h-3 mt-0.5 shrink-0" /> Suggest {DISTRIBUTIONS.find((x) => x.value === rec.distribution)?.label.toLowerCase()}
                          {rec.k !== undefined && rec.distribution === "normal" ? ` (k = ${rec.k})` : ""}: {rec.why}
                        </button>
                      )}
                      <details className="group">
                        <summary className="list-none cursor-pointer text-[0.75rem] text-zinc-500 hover:text-zinc-300">
                          {c.note ? <span className="text-zinc-500 line-clamp-2 group-open:hidden">{c.note}</span> : <span className="italic group-open:hidden">What it means, reference…</span>}
                          {c.reference && <span className="block text-zinc-600 line-clamp-1 group-open:hidden">Ref: {c.reference}</span>}
                          <span className="hidden group-open:inline text-zinc-400">Hide details</span>
                        </summary>
                        <div className="mt-1 space-y-1">
                          <textarea aria-label="What it means" rows={2} value={c.note ?? ""} placeholder="What it means, in plain words" onChange={(e) => setC(c.id, { note: e.target.value || undefined })} className="w-full px-2 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600" />
                          <textarea aria-label="Reference" rows={2} value={c.reference ?? ""} placeholder="Document, clause, revision" onChange={(e) => setC(c.id, { reference: e.target.value || undefined })} className="w-full px-2 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600" />
                        </div>
                      </details>
                      {r?.error && <span className="block text-[0.75rem] text-rose-300">{r.error}</span>}
                    </td>
                    <td className="px-2 py-1.5">
                      <input aria-label="Category" list="budget-cats" value={c.category} onChange={(e) => setC(c.id, { category: e.target.value })} className={`${cell} w-full`} />
                    </td>
                    <td className="px-2 py-1.5">
                      <select aria-label="Basis" value={c.basis ?? ""} title={BASES.find((x) => x.value === c.basis)?.hint ?? "Where the value comes from"} onChange={(e) => setC(c.id, { basis: (e.target.value || undefined) as ContributorBasis | undefined })} className={`h-8 px-2 rounded-lg border w-full ${basisCls(c.basis)}`}>
                        <option value="">—</option>
                        {BASES.map((x) => (
                          <option key={x.value} value={x.value}>
                            {x.value}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-1.5">
                      <select
                        aria-label="Given as"
                        value={c.input}
                        onChange={(e) => {
                          const input = e.target.value as ContributorInput;
                          setC(c.id, { input, ...(input === "readings" ? { distribution: "normal", k: 1 } : input === "mismatch" ? { distribution: "u-shaped" } : {}) });
                        }}
                        className={`${cell} w-full`}
                      >
                        {INPUTS.map((x) => (
                          <option key={x.value} value={x.value}>
                            {x.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-1.5">
                      <ValueCell c={c} unit={d.unit} stats={stats} onChange={(p) => setC(c.id, p)} />
                    </td>
                    <td className="px-2 py-1.5 space-y-1">
                      <select aria-label="Distribution" disabled={c.input === "readings"} value={c.distribution} onChange={(e) => setC(c.id, { distribution: e.target.value as Distribution })} className={`${cell} w-full disabled:opacity-50`} title={DISTRIBUTIONS.find((x) => x.value === c.distribution)?.hint}>
                        {DISTRIBUTIONS.map((x) => (
                          <option key={x.value} value={x.value}>
                            {x.label}
                          </option>
                        ))}
                      </select>
                      {c.distribution === "normal" && c.input !== "readings" && (
                        <label className="flex items-center gap-1 text-zinc-500">
                          stated at k =
                          <input aria-label="Stated k" inputMode="decimal" value={c.k ?? 2} onChange={(e) => Number(e.target.value) > 0 && setC(c.id, { k: Number(e.target.value) })} className={`${cell} h-7 w-14 font-mono text-right`} />
                        </label>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        aria-label="Divisor"
                        inputMode="decimal"
                        disabled={c.input === "readings"}
                        value={c.divisorOverride ?? ""}
                        placeholder={c.input === "readings" ? "1" : fmt(divisorFor(c), 4)}
                        title="Blank = from the distribution"
                        onChange={(e) => setC(c.id, { divisorOverride: e.target.value.trim() && Number(e.target.value) > 0 ? Number(e.target.value) : undefined })}
                        className={`${cell} w-full font-mono text-right disabled:opacity-50`}
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <SensitivityCell c={c} onChange={(p) => setC(c.id, p)} cls={`${cell} w-full font-mono text-right`} />
                    </td>
                    <td className="px-2 py-1.5">
                      {c.input === "readings" ? (
                        <span className="block h-8 leading-8 text-right font-mono text-zinc-400">{stats ? stats.n - 1 : "—"}</span>
                      ) : (
                        <input aria-label="Degrees of freedom" inputMode="numeric" value={c.dof ?? ""} placeholder="∞" onChange={(e) => setC(c.id, { dof: e.target.value.trim() && Number(e.target.value) > 0 ? Number(e.target.value) : undefined })} className={`${cell} w-full font-mono text-right`} />
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono text-zinc-100 whitespace-nowrap">{fmt(sh(r?.cu))}</td>
                    <td className="px-2 py-1.5">
                      {share !== undefined && (
                        <div className="flex items-center gap-1.5" title="Share of the CPU's variance">
                          <div className="flex-1 h-2 rounded-full bg-zinc-800 overflow-hidden">
                            <div className={`h-full ${share > 0.5 ? "bg-amber-400" : "bg-indigo-400"}`} style={{ width: `${Math.min(100, share * 100)}%` }} />
                          </div>
                          <span className="w-10 text-right font-mono text-zinc-400">{(share * 100).toFixed(share < 0.1 ? 1 : 0)}%</span>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
              {d.contributors.length === 0 && (
                <tr>
                  <td colSpan={12} className="px-4 py-8 text-center text-zinc-500">
                    No contributors yet. Start from one of the lists above, or add them one at a time.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <datalist id="budget-cats">
            {CATEGORIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
        <button type="button" onClick={() => addRow({})} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
          <Plus className="w-3.5 h-3.5" /> Add a contributor
        </button>
        <div className="flex flex-wrap items-center gap-2 text-zinc-500">
          <span>Basis:</span>
          {BASES.map((x) => (
            <span key={x.value} title={x.hint} className={`px-2 py-0.5 rounded-md border ${x.cls}`}>
              {x.value}
              {counts[x.value] ? ` · ${counts[x.value]}` : ""}
            </span>
          ))}
          {(counts.Placeholder ?? 0) > 0 && <span className="text-rose-300">{counts.Placeholder} placeholder line{counts.Placeholder === 1 ? "" : "s"} still to replace with your own data.</span>}
        </div>

        {/* Results */}
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_24rem] gap-4">
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <table className="w-full">
              <thead className="bg-zinc-900/80 text-[0.75rem] text-zinc-400">
                <tr>
                  {["At", "Combined u", "ν eff", "k", "Expanded CPU"].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium text-right first:text-left">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60 font-mono">
                {[
                  ["Range low", result?.low],
                  ["Range high", result?.high],
                  ...(atResult ? [[`At ${at ?? d.rangeHigh}${Object.keys(givenAll).length ? " with the tried inputs" : ""}`, atResult] as const] : []),
                ].map(([label, r]) => (
                  <tr key={String(label)}>
                    <td className="px-3 py-2 text-left font-sans text-zinc-300">
                      {String(label)} <span className="font-mono text-zinc-500">({typeof r === "object" && r ? r.at : ""} {d.unit === "%" ? "" : d.unit})</span>
                    </td>
                    <td className="px-3 py-2 text-right">{fmt(sh(typeof r === "object" ? r?.uc : undefined))}</td>
                    <td className="px-3 py-2 text-right">{typeof r === "object" && r ? (Number.isFinite(r.veff) ? r.veff.toFixed(1) : "∞") : "—"}</td>
                    <td className="px-3 py-2 text-right">{typeof r === "object" && r ? r.k.toFixed(2) : "—"}</td>
                    <td className="px-3 py-2 text-right text-indigo-200">±{fmt(sh(typeof r === "object" ? r?.U : undefined))} {unitLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center gap-3 px-3 py-2 border-t border-zinc-800 text-zinc-400">
              <label className="flex items-center gap-1.5">
                Work it out at
                <input aria-label="Evaluate at" inputMode="decimal" value={evalAt} onChange={(e) => setEvalAt(e.target.value)} placeholder="a value" className={`${cell} h-7 w-28 font-mono text-right`} />
              </label>
              <span className="flex-1" />
              <label className="flex items-center gap-1.5">
                Coverage
                <select aria-label="Coverage" value={d.kMode} onChange={(e) => set({ kMode: e.target.value as "veff" | "fixed" })} className={`${cell} h-7`}>
                  <option value="veff">k from ν eff (~95.45 %)</option>
                  <option value="fixed">Fixed k</option>
                </select>
              </label>
              {d.kMode === "fixed" && <input aria-label="Fixed k" inputMode="decimal" value={d.fixedK ?? 2} onChange={(e) => Number(e.target.value) > 0 && set({ fixedK: Number(e.target.value) })} className={`${cell} h-7 w-16 font-mono text-right`} />}
            </div>
          </div>
          <div className="p-4 rounded-xl border border-indigo-500/30 bg-indigo-500/5 space-y-2">
            <span className="block text-zinc-400">CPU for the table{d.inputs?.length ? " (at the default inputs)" : ""}</span>
            {d.inputs?.length ? (
              <span className="block px-2 py-1 rounded-md bg-sky-500/10 border border-sky-500/30 text-sky-200">
                Modular: the table keeps this budget and each run works the CPU out at its own point, with its own {d.inputs.map((x) => x.name).join(", ")}.
              </span>
            ) : null}
            <span className="block text-xl font-mono font-semibold text-indigo-100">{result ? result.spec : "—"}</span>
            {result?.slope !== undefined && (
              <span className="block font-mono text-indigo-200">
                CPU = {perUnit(result.slope)} × {isLength ? "L" : "x"} + {fmt(sh(result.intercept ?? 0))} {dispUnit}
              </span>
            )}
            {result?.slope !== undefined && isLength && d.unit === "in" && (
              <span className="block font-mono text-zinc-400">
                Metric: {fmt(toMetric(result.slope, "in", "µm")! / 25.4)} µm/mm × L + {fmt(toMetric(result.intercept ?? 0, "in", "µm"))} µm
              </span>
            )}
            <span className="block text-zinc-400">
              k = {result ? result.k.toFixed(2) : "—"} · {d.functionName || "no function"} {d.rangeLow}–{d.rangeHigh} {d.unit === "%" ? "" : d.unit}
            </span>
            {(result?.low.errors.length ?? 0) > 0 && <p className="text-rose-300">{result!.low.errors.length} contributor{result!.low.errors.length === 1 ? " has" : "s have"} a problem.</p>}
            <p className="text-zinc-500">
              {d.unit === "%"
                ? "A relative budget is written as % of reading, rounded up."
                : "Worked out at both ends of the range and written as a straight line (%rdg + floor) when it grows with the reading. The slope and floor are rounded up, so the line never states less than the full root-sum-square: see the check."}
            </p>
          </div>
        </div>
        {check.length > 0 && (
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <div className="px-3 py-2 bg-zinc-900/80 text-zinc-300 flex items-center gap-2">
              <span className="font-medium">Check: the stated CPU against the full root-sum-square</span>
              <span className={check.every((x) => x.margin >= -1e-15) ? "text-emerald-300" : "text-rose-300"}>
                {check.every((x) => x.margin >= -1e-15) ? "never below it" : "below it somewhere: widen the line"}
              </span>
            </div>
            <table className="w-full font-mono">
              <thead className="text-[0.75rem] text-zinc-500 font-sans">
                <tr>
                  {["At", `Full RSS U (${unitLabel})`, `Stated CPU (${unitLabel})`, `Margin (${unitLabel})`].map((h) => (
                    <th key={h} className="px-3 py-1.5 font-medium text-right first:text-left">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {check.map((x) => (
                  <tr key={x.at}>
                    <td className="px-3 py-1.5 text-left text-zinc-300">
                      {fmt(x.at, 4)} {d.unit}
                    </td>
                    <td className="px-3 py-1.5 text-right">{fmt(sh(x.rss))}</td>
                    <td className="px-3 py-1.5 text-right text-indigo-200">{fmt(sh(x.line))}</td>
                    <td className={`px-3 py-1.5 text-right ${x.margin >= -1e-15 ? "text-zinc-400" : "text-rose-300"}`}>{fmt(sh(x.margin))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <label className="block space-y-1">
          <span className="block text-zinc-400">Notes</span>
          <textarea aria-label="Budget notes" value={d.note ?? ""} onChange={(e) => set({ note: e.target.value })} rows={2} className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" />
        </label>
      </div>

      <div className="px-6 py-3 border-t border-zinc-800 flex items-center justify-end gap-2 text-xs">
        <button type="button" onClick={() => void requestClose()} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
          Cancel
        </button>
        <button type="button" disabled={busy || !d.name.trim()} onClick={() => void save(false)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 disabled:opacity-40 cursor-pointer">
          <Save className="w-3.5 h-3.5" /> Save
        </button>
        <button
          type="button"
          disabled={busy || !d.name.trim() || !d.standardAssetId || !d.functionName.trim() || !result || (result.low.errors.length ?? 0) > 0}
          title={!d.standardAssetId ? "Pick the standard first" : !d.functionName.trim() ? "Name the function first" : undefined}
          onClick={() => void save(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" /> Save and send to {d.standardAssetId ?? "the standard"}'s table{(d.withStandardIds ?? []).length ? ` (with ${(d.withStandardIds ?? []).join(", ")})` : ""}
        </button>
      </div>
    </Modal>
  );
}

/** A number, or a formula of the inputs (e.g. 1/(2*tan(rad(30)))); kept as text while typing. */
function SensitivityCell({ c, onChange, cls }: { c: BudgetContributor; onChange: (p: Partial<BudgetContributor>) => void; cls: string }) {
  const [text, setText] = useState(c.sensitivityFormula ?? (c.sensitivity !== undefined ? String(c.sensitivity) : ""));
  return (
    <input
      aria-label="Sensitivity"
      value={text}
      placeholder="1"
      title={c.sensitivityFormula ? `Formula: ${c.sensitivityFormula}` : "A number, or a formula of the budget's inputs"}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        const t = v.trim();
        if (!t) onChange({ sensitivity: undefined, sensitivityFormula: undefined });
        else if (Number.isFinite(Number(t))) onChange({ sensitivity: Number(t), sensitivityFormula: undefined });
        else onChange({ sensitivity: undefined, sensitivityFormula: t });
      }}
      className={`${cls} ${c.sensitivityFormula ? "text-sky-200" : ""}`}
    />
  );
}

function swap<T>(list: T[], i: number, j: number): T[] {
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** The value inputs, which depend on how the contributor is given. */
function ValueCell({ c, unit, stats, onChange }: { c: BudgetContributor; unit: string; stats: { n: number; mean: number; s: number } | null; onChange: (p: Partial<BudgetContributor>) => void }) {
  const cell = "h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 font-mono";
  const num = (v: string) => (v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined);
  switch (c.input) {
    case "readings":
      return (
        <div className="space-y-1">
          <textarea aria-label="Readings" rows={2} value={c.readings ?? ""} placeholder="Readings, separated by spaces or commas" onChange={(e) => onChange({ readings: e.target.value })} className="w-full px-2 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 font-mono" />
          <span className="flex items-center gap-1.5 text-zinc-500">
            {stats ? `n = ${stats.n}, s = ${formatMetrologyNumber(stats.s, 3)}` : "need 2+ readings"} · run reports mean of
            <input aria-label="Mean of" inputMode="numeric" value={c.meanOf ?? 1} onChange={(e) => onChange({ meanOf: Math.max(1, Math.round(Number(e.target.value) || 1)) })} className={`${cell} h-6 w-12 text-right`} />
          </span>
        </div>
      );
    case "mismatch":
      return (
        <div className="flex flex-wrap items-center gap-1.5 text-zinc-500">
          |Γ| source
          <input aria-label="Gamma source" inputMode="decimal" value={c.gammaSource ?? ""} onChange={(e) => onChange({ gammaSource: num(e.target.value) })} className={`${cell} w-20 text-right`} />
          |Γ| load
          <input aria-label="Gamma load" inputMode="decimal" value={c.gammaLoad ?? ""} onChange={(e) => onChange({ gammaLoad: num(e.target.value) })} className={`${cell} w-20 text-right`} />
          <span title="Type a VSWR to convert it">
            VSWR→|Γ|:{" "}
            <input
              aria-label="VSWR"
              placeholder="1.2"
              inputMode="decimal"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const v = Number((e.target as HTMLInputElement).value);
                  if (v >= 1) onChange({ gammaLoad: Number(vswrToGamma(v).toFixed(4)) });
                }
              }}
              className={`${cell} h-7 w-14 text-right`}
            />
          </span>
        </div>
      );
    case "thermal":
      return (
        <div className="flex flex-wrap items-center gap-1.5 text-zinc-500">
          L
          <input aria-label="Length" inputMode="decimal" value={c.length ?? ""} placeholder="point" onChange={(e) => onChange({ length: num(e.target.value) })} className={`${cell} w-20 text-right`} />
          α /°C
          <input aria-label="Alpha" inputMode="decimal" value={c.alpha ?? ""} placeholder="11.5e-6" onChange={(e) => onChange({ alpha: num(e.target.value) })} className={`${cell} w-24 text-right`} />
          ΔT °C
          <input aria-label="Delta T" inputMode="decimal" value={c.deltaT ?? ""} onChange={(e) => onChange({ deltaT: num(e.target.value) })} className={`${cell} w-16 text-right`} />
        </div>
      );
    case "formula":
      return (
        <div className="flex items-center gap-1.5">
          <span className="text-zinc-500">±</span>
          <input aria-label="Formula" value={c.value ?? ""} placeholder="e.g. 11 + 1.5*W" title="Uses the budget's inputs and L (the point)" onChange={(e) => onChange({ value: e.target.value })} className={`${cell} flex-1 min-w-[9rem]`} />
          {unit !== "%" && <input aria-label="Value unit" value={c.unit ?? ""} placeholder={unit} title="Unit of the formula's result; blank = the budget's" onChange={(e) => onChange({ unit: e.target.value || undefined })} className={`${cell} w-16`} />}
        </div>
      );
    case "percent":
      return (
        <div className="flex items-center gap-1.5 text-zinc-500">
          ±<input aria-label="Percent" inputMode="decimal" value={c.value ?? ""} onChange={(e) => onChange({ value: e.target.value })} className={`${cell} w-28 text-right`} /> % of reading
        </div>
      );
    default:
      return (
        <div className="flex items-center gap-1.5">
          <span className="text-zinc-500">±</span>
          <input aria-label="Value" value={c.value ?? ""} placeholder={unit === "%" ? "e.g. 0.5" : "e.g. 0.0002 or 5ppm + 1µV"} onChange={(e) => onChange({ value: e.target.value })} className={`${cell} flex-1 min-w-[9rem]`} />
          {unit !== "%" && <input aria-label="Value unit" value={c.unit ?? ""} placeholder={unit} title="Unit of plain numbers in the value; blank = the budget's" onChange={(e) => onChange({ unit: e.target.value || undefined })} className={`${cell} w-16`} />}
        </div>
      );
  }
}

/**
 * A modular budget's inputs: each is a default value or a formula of earlier inputs and L, and a
 * run fills it in when its sheet has a row tagged with the same name (or, for TPI and D, from the
 * thread designation in the sheet's or item's name).
 */
function InputsEditor({
  inputs,
  onChange,
  resolved,
  tryInputs,
  setTryInputs,
  cell,
}: {
  inputs: BudgetInput[];
  onChange: (inputs: BudgetInput[]) => void;
  resolved: ReturnType<typeof resolveInputs>;
  tryInputs: Record<string, string>;
  setTryInputs: (f: (cur: Record<string, string>) => Record<string, string>) => void;
  cell: string;
}) {
  const [open, setOpen] = useState(inputs.length > 0);
  const setI = (i: number, patch: Partial<BudgetInput>) => onChange(inputs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-indigo-300 hover:text-indigo-200 cursor-pointer" title="For budgets that change with the item, e.g. a thread plug's pitch and wire size">
        + Make it modular: add inputs the contributors are worked out from
      </button>
    );
  const fmtV = (v?: number) => (v === undefined ? "—" : formatMetrologyNumber(v, 5));
  return (
    <section className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 space-y-2" aria-label="Budget inputs">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-semibold text-sky-100">Inputs</span>
        <span className="text-zinc-400">
          A run fills an input from the sheet row tagged with the same name, or TPI and D from a thread designation in the sheet's or item's name (1/4-20, #10-32, M6x1). Otherwise its formula, then its default. L is the point.
        </span>
      </div>
      <table className="w-full">
        <thead className="text-[0.75rem] text-zinc-500 text-left">
          <tr>
            <th className="px-1 font-medium w-24">Name</th>
            <th className="px-1 font-medium">What it is</th>
            <th className="px-1 font-medium w-20">Unit</th>
            <th className="px-1 font-medium w-28">Default</th>
            <th className="px-1 font-medium">Or worked out as</th>
            <th className="px-1 font-medium w-28 text-right">Now</th>
            <th className="px-1 font-medium w-24">Try with</th>
            <th className="w-8" />
          </tr>
        </thead>
        <tbody>
          {inputs.map((x, i) => (
            <tr key={i} className="align-top">
              <td className="px-1 py-0.5">
                <input aria-label="Input name" value={x.name} onChange={(e) => setI(i, { name: e.target.value.replace(/[^A-Za-z0-9_]/g, "") })} className={`${cell} w-full font-mono`} />
              </td>
              <td className="px-1 py-0.5">
                <input aria-label="Input label" value={x.label} onChange={(e) => setI(i, { label: e.target.value })} className={`${cell} w-full`} />
              </td>
              <td className="px-1 py-0.5">
                <input aria-label="Input unit" value={x.unit ?? ""} onChange={(e) => setI(i, { unit: e.target.value || undefined })} className={`${cell} w-full font-mono`} />
              </td>
              <td className="px-1 py-0.5">
                <input aria-label="Input default" inputMode="decimal" value={x.value ?? ""} onChange={(e) => setI(i, { value: e.target.value.trim() && Number.isFinite(Number(e.target.value)) ? Number(e.target.value) : undefined })} className={`${cell} w-full font-mono text-right`} />
              </td>
              <td className="px-1 py-0.5">
                <input aria-label="Input formula" value={x.formula ?? ""} placeholder="—" onChange={(e) => setI(i, { formula: e.target.value || undefined })} className={`${cell} w-full font-mono`} />
              </td>
              <td className="px-1 py-0.5 text-right font-mono text-zinc-200 whitespace-nowrap leading-8">
                {fmtV(resolved.vars[x.name])}
                <span className="ml-1 text-[0.75rem] text-zinc-500">{resolved.from[x.name] ?? ""}</span>
              </td>
              <td className="px-1 py-0.5">
                <input aria-label={`Try ${x.name}`} inputMode="decimal" value={tryInputs[x.name] ?? ""} placeholder="as a run" onChange={(e) => setTryInputs((cur) => ({ ...cur, [x.name]: e.target.value }))} className={`${cell} w-full font-mono text-right`} />
              </td>
              <td className="px-1 py-0.5">
                <button type="button" aria-label={`Remove input ${x.name}`} onClick={() => onChange(inputs.filter((_, j) => j !== i))} className="p-1.5 text-zinc-600 hover:text-rose-400 cursor-pointer">
                  <Trash2 className="w-3 h-3" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {resolved.errors.length > 0 && <p className="text-rose-300">{resolved.errors.join(" · ")}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => onChange([...inputs, { name: `X${inputs.length + 1}`, label: "", value: 0 }])} className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
          <Plus className="w-3 h-3" /> Add an input
        </button>
        <label className="flex items-center gap-1.5 text-zinc-400">
          Try a thread designation
          <input aria-label="Try a thread designation" value={tryInputs.__thread ?? ""} placeholder="e.g. 1/2-13 UNC" onChange={(e) => setTryInputs((cur) => ({ ...cur, __thread: e.target.value }))} className={`${cell} h-7 w-36`} />
        </label>
        {Object.values(tryInputs).some((v) => v.trim()) && (
          <button type="button" onClick={() => setTryInputs(() => ({}))} className="text-zinc-400 hover:text-zinc-200 cursor-pointer">
            Clear the tried values
          </button>
        )}
      </div>
    </section>
  );
}
