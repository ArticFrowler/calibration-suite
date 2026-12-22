import { useMemo, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Field } from "./ui/Field";
import { Combobox } from "./ui/Combobox";
import { useDb } from "../data/hooks";
import { isAnyValue, knownMakes, knownModels, similarTo } from "../utils/catalog";

/**
 * Make and model, each picked from what the lab already knows (the model list follows the make).
 * Something typed that's close to a known value but not the same gets a "Did you mean" note,
 * which can be taken or dismissed, since a similar item can be a different one.
 */
export function MakeModelFields({
  make,
  model,
  onMake,
  onModel,
  modelRequired,
  modelError,
  allowAny,
  makeHint,
  modelHint,
}: {
  make: string;
  model: string;
  onMake: (v: string) => void;
  onModel: (v: string) => void;
  modelRequired?: boolean;
  modelError?: string;
  /** Sheets: blank or "Universal" / "All Models" fits anything. */
  allowAny?: boolean;
  makeHint?: string;
  modelHint?: string;
}) {
  const db = useDb();
  const makes = useMemo(() => knownMakes(db), [db]);
  const models = useMemo(() => knownModels(db, make), [db, make]);
  // Values the user said to keep as typed.
  const [kept, setKept] = useState<Set<string>>(new Set());
  const makeLike = kept.has(`make:${make}`) ? [] : similarTo(make, makes);
  // Models are checked against this make's models; with a make nobody has used yet, against all.
  const modelPool = models.length ? models : knownModels(db, "");
  const modelLike = kept.has(`model:${make}|${model}`) ? [] : similarTo(model, modelPool);
  const keep = (k: string) => setKept((s) => new Set(s).add(k));

  return (
    <>
      <Field label="Manufacturer" hint={makeLike.length ? undefined : makeHint}>
        <Combobox value={make} onChange={onMake} options={allowAny ? ["Universal", ...makes] : makes} placeholder={allowAny ? "Universal" : "e.g. Fluke"} ariaLabel="Manufacturer" />
        {makeLike.length > 0 && <DidYouMean values={makeLike} onUse={onMake} onKeep={() => keep(`make:${make}`)} typed={make} />}
      </Field>
      <Field label="Model" required={modelRequired} error={modelError} hint={modelLike.length ? undefined : modelHint}>
        <Combobox
          value={model}
          onChange={onModel}
          options={allowAny ? ["All Models", ...models] : models}
          placeholder={allowAny ? "All Models" : "e.g. 87V"}
          ariaLabel="Model"
          invalid={Boolean(modelError)}
          className="font-mono"
          emptyText={isAnyValue(make) ? "No models known yet." : `No ${make} models known yet. Type a new one.`}
        />
        {modelLike.length > 0 && <DidYouMean values={modelLike} onUse={onModel} onKeep={() => keep(`model:${make}|${model}`)} typed={model} />}
      </Field>
    </>
  );
}

function DidYouMean({ values, onUse, onKeep, typed }: { values: string[]; onUse: (v: string) => void; onKeep: () => void; typed: string }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-[0.75rem] text-amber-300" role="status">
      <AlertTriangle className="w-3.5 h-3.5" /> Did you mean
      {values.map((v) => (
        <button key={v} type="button" onClick={() => onUse(v)} className="px-1.5 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-100 font-medium cursor-pointer">
          {v}
        </button>
      ))}
      <button type="button" onClick={onKeep} className="px-1.5 py-0.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
        No, keep “{typed.trim()}”
      </button>
    </span>
  );
}
