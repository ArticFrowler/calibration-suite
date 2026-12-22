import { Plus, Trash2, Wrench } from "lucide-react";
import { useAssetViews, useDb } from "../data/hooks";
import { StandardNeed } from "../types/metrology";
import { newId } from "../utils/ids";
import { needLabel, standardsForNeed } from "../utils/standards";
import { standardBlockReason } from "../utils/status";

/**
 * The standards a sheet needs, by kind: a type, optionally a subtype, and an accuracy if it
 * matters. A dimensional sheet might need a length measuring machine and a gauge block set.
 * Any in-date standard of that kind is offered when the sheet is run.
 */
export function StandardNeedsEditor({ needs, onChange, sectionNames }: { needs: StandardNeed[]; onChange: (n: StandardNeed[]) => void; sectionNames: string[] }) {
  const db = useDb();
  const assets = useAssetViews();
  const types = db.taxonomy.filter((t) => t.active !== false);
  // Kinds of standard the lab has, offered as one-click adds.
  const quick = [
    ...new Map(
      assets
        .filter((a) => a.isStandard && a.lifecycle === "Active")
        .map((a) => [`${a.typeId}|${a.subtypeId}`, { typeId: a.typeId, subtypeId: a.subtypeId }])
    ).values(),
  ].filter((q) => !needs.some((n) => n.typeId === q.typeId && n.subtypeId === q.subtypeId));
  const set = (i: number, patch: Partial<StandardNeed>) => onChange(needs.map((n, k) => (k === i ? { ...n, ...patch } : n)));
  const cell = "h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100";

  return (
    <div className="space-y-2">
      <span className="flex items-center gap-1.5 text-xs text-zinc-400">
        <Wrench className="w-3.5 h-3.5 text-indigo-400" /> Standards needed
        <span className="text-zinc-500">— by kind, so any in-date one fits. Add one for each standard the run uses.</span>
      </span>
      {needs.length === 0 && <p className="text-zinc-500">None yet. The run will offer every standard.</p>}
      {needs.map((n, i) => {
        const type = db.taxonomy.find((t) => t.id === n.typeId);
        const fits = standardsForNeed(assets, n);
        const usable = fits.filter((a) => !standardBlockReason(a));
        return (
          <div key={n.id} className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-zinc-950/50 border border-zinc-800">
            <select aria-label="Standard type" value={n.typeId} onChange={(e) => set(i, { typeId: e.target.value, subtypeId: undefined })} className={`${cell} w-44`}>
              {types.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select aria-label="Standard sub-discipline" value={n.subtypeId ?? ""} onChange={(e) => set(i, { subtypeId: e.target.value || undefined })} className={`${cell} w-52`}>
              <option value="">Any {type?.name ?? ""}</option>
              {(type?.subtypes ?? [])
                .filter((s) => s.active !== false || s.id === n.subtypeId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
            <input aria-label="Accuracy needed" value={n.accuracy ?? ""} placeholder="Accuracy needed (optional), e.g. 0.00002 in or 4:1" onChange={(e) => set(i, { accuracy: e.target.value || undefined })} className={`${cell} w-64`} />
            <input aria-label="Used for" list="need-sections" value={n.usedFor ?? ""} placeholder="Used for (optional)" onChange={(e) => set(i, { usedFor: e.target.value || undefined })} className={`${cell} w-44`} />
            <span className={`flex-1 min-w-[10rem] ${usable.length ? "text-emerald-300" : fits.length ? "text-amber-300" : "text-rose-300"}`} title={fits.map((a) => `${a.id} ${a.status}`).join(", ")}>
              {fits.length === 0
                ? "No standard of this kind in the lab yet"
                : `${usable.length} of ${fits.length} usable: ${fits
                    .slice(0, 4)
                    .map((a) => a.id)
                    .join(", ")}${fits.length > 4 ? "…" : ""}`}
            </span>
            <button type="button" aria-label="Remove this standard" onClick={() => onChange(needs.filter((_, k) => k !== i))} className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-300 hover:bg-zinc-800 cursor-pointer">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
      <datalist id="need-sections">
        {sectionNames.filter(Boolean).map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onChange([...needs, { id: newId("need"), typeId: types[0]?.id ?? "", subtypeId: undefined }])}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" /> Add a standard
        </button>
        {quick.slice(0, 8).map((q) => (
          <button
            key={`${q.typeId}|${q.subtypeId}`}
            type="button"
            onClick={() => onChange([...needs, { id: newId("need"), ...q }])}
            className="px-2 py-1 rounded-md border border-dashed border-zinc-700 text-zinc-400 hover:text-zinc-100 hover:border-zinc-500 cursor-pointer"
          >
            + {needLabel(db, q)}
          </button>
        ))}
      </div>
    </div>
  );
}
