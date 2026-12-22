import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { Archive, Plus, RotateCcw, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Toggle } from "./ui/Field";
import { useConfirm } from "./ui/Confirm";
import { EquipmentType } from "../types/metrology";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { newId } from "../utils/ids";
import { withToast } from "../utils/notify";

/**
 * Equipment types and subtypes (D4 step 8, B11): add, rename and retire. Calibration intervals
 * are set on each asset, not by subtype. Retired ones stay on existing assets and sheets but are
 * hidden from the pickers for new ones.
 */
export function TaxonomyModal({ onClose }: { onClose: () => void }) {
  const db = useDb();
  const confirm = useConfirm();
  const [types, setTypes] = useState<EquipmentType[]>(() => structuredClone(db.taxonomy));
  const [showRetired, setShowRetired] = useState(false);
  const [newType, setNewType] = useState("");
  const [newSub, setNewSub] = useState<Record<string, string>>({});
  const [saving, whileBusy] = useBusy();

  const uses = (subId: string) => ({
    assets: db.assets.filter((a) => a.subtypeId === subId && a.lifecycle === "Active").length,
    sheets: db.templates.filter((t) => t.subtypeId === subId && t.active).length,
  });

  const patchType = (id: string, p: Partial<EquipmentType>) => setTypes((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));
  const patchSub = (typeId: string, subId: string, p: Partial<EquipmentType["subtypes"][number]>) =>
    setTypes((ts) => ts.map((t) => (t.id === typeId ? { ...t, subtypes: t.subtypes.map((s) => (s.id === subId ? { ...s, ...p } : s)) } : t)));

  // Plain-words list of what changed, for the log.
  const summary = useMemo(() => {
    const out: string[] = [];
    const oldTypes = new Map(db.taxonomy.map((t) => [t.id, t]));
    for (const t of types) {
      const o = oldTypes.get(t.id);
      if (!o) {
        out.push(`Added type "${t.name}"`);
        continue;
      }
      if (o.name !== t.name) out.push(`Renamed type "${o.name}" to "${t.name}"`);
      if ((o.active !== false) !== (t.active !== false)) out.push(`${t.active === false ? "Retired" : "Restored"} type "${t.name}"`);
      const oldSubs = new Map(o.subtypes.map((s) => [s.id, s]));
      for (const s of t.subtypes) {
        const os = oldSubs.get(s.id);
        if (!os) out.push(`Added sub-discipline "${s.name}" under "${t.name}"`);
        else {
          if (os.name !== s.name) out.push(`Renamed sub-discipline "${os.name}" to "${s.name}"`);
          if ((os.active !== false) !== (s.active !== false)) out.push(`${s.active === false ? "Retired" : "Restored"} subtype "${s.name}"`);
        }
      }
    }
    return out;
  }, [types, db.taxonomy]);

  const problems = useMemo(() => {
    const p: string[] = [];
    const seenT = new Set<string>();
    for (const t of types) {
      const k = t.name.trim().toLowerCase();
      if (!k) p.push("A type has no name.");
      else if (seenT.has(k)) p.push(`Two disciplines are called "${t.name.trim()}".`);
      seenT.add(k);
      const seenS = new Set<string>();
      for (const s of t.subtypes) {
        const ks = s.name.trim().toLowerCase();
        if (!ks) p.push(`A sub-discipline under "${t.name}" has no name.`);
        else if (seenS.has(ks)) p.push(`"${t.name}" has two sub-disciplines called "${s.name.trim()}".`);
        seenS.add(ks);
      }
    }
    return p;
  }, [types]);

  const close = async () => {
    if (summary.length && !(await confirm({ title: "Close without saving?", message: `${summary.length} change(s) will be lost.`, confirmLabel: "Discard", danger: true }))) return;
    onClose();
  };

  const save = () =>
    whileBusy(async () => {
      if (!summary.length || problems.length || saving) return;
      const cleaned = types.map((t) => ({ ...t, name: t.name.trim(), subtypes: t.subtypes.map((s) => ({ ...s, name: s.name.trim() })) }));
      await withToast(api.saveTaxonomy(cleaned, summary), "Disciplines saved");
      onClose();
    });

  const shownTypes = types.filter((t) => showRetired || t.active !== false);

  return (
    <Modal open onRequestClose={close} size="lg" labelledBy="tax-title">
      <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between">
        <h2 id="tax-title" className="text-base font-semibold text-zinc-100">
          Disciplines and sub-disciplines
        </h2>
        <div className="flex items-center gap-3 text-xs">
          <Toggle checked={showRetired} onChange={setShowRetired} label="Show retired" />
          <button type="button" onClick={close} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
        <p className="text-zinc-400">
          Retiring hides a discipline or sub-discipline from the pickers for new assets and sheets. Existing assets and sheets keep it.
        </p>
        {shownTypes.map((t) => {
          const retired = t.active === false;
          return (
            <div key={t.id} className={`rounded-xl border border-zinc-800 overflow-hidden ${retired ? "opacity-60" : ""}`}>
              <div className="px-3 py-2 bg-zinc-900 flex items-center gap-2">
                <input
                  value={t.name}
                  aria-label="Discipline name"
                  onChange={(e) => patchType(t.id, { name: e.target.value })}
                  className="flex-1 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 font-semibold text-zinc-100"
                />
                <button
                  type="button"
                  onClick={() => patchType(t.id, { active: retired ? true : false })}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg cursor-pointer ${retired ? "text-emerald-300 hover:bg-zinc-800" : "text-rose-300 hover:bg-rose-500/10"}`}
                >
                  {retired ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />} {retired ? "Restore" : "Retire"}
                </button>
              </div>
              <table className="w-full">
                <thead className="text-zinc-500">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-medium">Sub-discipline</th>
                    <th className="px-3 py-1.5 text-left font-medium w-40">In use</th>
                    <th className="w-24" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {t.subtypes
                    .filter((s) => showRetired || s.active !== false)
                    .map((s) => {
                      const sRetired = s.active === false;
                      const u = uses(s.id);
                      return (
                        <tr key={s.id} className={sRetired ? "opacity-60" : ""}>
                          <td className="px-3 py-1">
                            <input
                              value={s.name}
                              aria-label="Sub-discipline name"
                              onChange={(e) => patchSub(t.id, s.id, { name: e.target.value })}
                              className="w-full h-7 px-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100"
                            />
                          </td>
                          <td className="px-3 py-1 text-zinc-500">
                            {u.assets} asset{u.assets === 1 ? "" : "s"} · {u.sheets} sheet{u.sheets === 1 ? "" : "s"}
                          </td>
                          <td className="px-3 py-1 text-right">
                            <button
                              type="button"
                              onClick={() => patchSub(t.id, s.id, { active: sRetired })}
                              className={`px-2 py-1 rounded cursor-pointer ${sRetired ? "text-emerald-300 hover:bg-zinc-800" : "text-rose-300 hover:bg-rose-500/10"}`}
                            >
                              {sRetired ? "Restore" : "Retire"}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
              {!retired && (
                <form
                  className="px-3 py-2 flex gap-2 border-t border-zinc-800/60"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = (newSub[t.id] ?? "").trim();
                    if (!name) return;
                    patchType(t.id, { subtypes: [...t.subtypes, { id: newId("sub"), name, active: true }] });
                    setNewSub((m) => ({ ...m, [t.id]: "" }));
                  }}
                >
                  <input
                    value={newSub[t.id] ?? ""}
                    placeholder="New sub-discipline…"
                    onChange={(e) => setNewSub((m) => ({ ...m, [t.id]: e.target.value }))}
                    className="flex-1 h-7 px-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
                  />
                  <button type="submit" className="inline-flex items-center gap-1 px-2.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                    <Plus className="w-3.5 h-3.5" /> Sub-discipline
                  </button>
                </form>
              )}
            </div>
          );
        })}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const name = newType.trim();
            if (!name) return;
            setTypes((ts) => [...ts, { id: newId("type"), name, subtypes: [], active: true }]);
            setNewType("");
          }}
        >
          <input
            value={newType}
            placeholder="New discipline…"
            onChange={(e) => setNewType(e.target.value)}
            className="flex-1 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
          />
          <button type="submit" className="inline-flex items-center gap-1 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
            <Plus className="w-3.5 h-3.5" /> Discipline
          </button>
        </form>
      </div>

      <div className="px-6 py-3 border-t border-zinc-800/80 flex items-center justify-between gap-3 text-xs">
        <span className={problems.length ? "text-rose-300" : "text-zinc-500"}>
          {problems[0] ?? (summary.length ? `${summary.length} change${summary.length === 1 ? "" : "s"} to save` : "No changes")}
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={close} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            disabled={!summary.length || problems.length > 0 || saving}
            onClick={() => void save()}
            className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
          >
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}
