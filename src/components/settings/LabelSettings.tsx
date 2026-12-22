import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { AppSettings, LabelDesign, LabelField, LabelTape } from "../../types/metrology";
import { Field, Select, TextInput, Toggle } from "../ui/Field";
import { iconBtn } from "../ui/buttons";
import { LABEL_FIELDS, TAPES } from "../../utils/gaugeLabel";
import { LabelPreview } from "../LabelPrintModal";
import { useDb } from "../../data/hooks";

type Set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => void;

const LENGTHS = [0, 1, 1.25, 1.5, 2, 2.5, 3, 4];

/** Settings → Labels: the one label design every user prints (the tape is picked when printing). */
export function LabelSettings({ draft, set }: { draft: AppSettings; set: Set }) {
  const db = useDb();
  const l = draft.label;
  const put = (patch: Partial<LabelDesign>) => set("label", { ...l, ...patch });
  const sample = db.assets.find((a) => a.lifecycle === "Active" && a.dueDate) ?? db.assets[0];
  const [tape, setTape] = useState<LabelTape>(l.defaultTape);
  const toggle = (f: LabelField) => put({ fields: l.fields.includes(f) ? l.fields.filter((x) => x !== f) : [...l.fields, f] });
  const move = (i: number, d: -1 | 1) => {
    const next = [...l.fields];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    put({ fields: next });
  };
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Heading" hint='A first line such as "CALIBRATED". Blank for none.'>
            <TextInput aria-label="Label heading" maxLength={24} value={l.heading} onChange={(e) => put({ heading: e.target.value })} />
          </Field>
          <Field label="Length" hint="Along the tape. Auto makes it as long as the text needs.">
            <Select aria-label="Label length" value={String(l.lengthIn)} onChange={(e) => put({ lengthIn: Number(e.target.value) })}>
              {LENGTHS.map((n) => (
                <option key={n} value={n}>
                  {n ? `${n}"` : "Auto"}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Tape picked first" hint="Whoever prints can still pick another.">
            <Select aria-label="Default tape" value={l.defaultTape} onChange={(e) => put({ defaultTape: e.target.value as LabelTape })}>
              {TAPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Dates">
            <Select aria-label="Label dates" value={l.dateStyle} onChange={(e) => put({ dateStyle: e.target.value as LabelDesign["dateStyle"] })}>
              <option value="app">The app's date format</option>
              <option value="iso">2026-12-18</option>
              <option value="us">12/18/2026</option>
              <option value="short">18DEC26</option>
            </Select>
          </Field>
        </div>
        {!l.fields.length && !l.heading.trim() && <p className="text-rose-300">Put at least one line on the label.</p>}
        <Toggle checked={l.captions} onChange={(v) => put({ captions: v })} label="Captions (ID, CAL, DUE, LOC)" hint="Off leaves more room for the text on small tapes." />
        <div className="rounded-lg border border-zinc-800 divide-y divide-zinc-800/70">
          {l.fields.map((f, i) => (
            <div key={f} className="flex items-center gap-2 px-3 py-1.5">
              <input type="checkbox" checked onChange={() => toggle(f)} aria-label={`Show ${f}`} className="accent-indigo-500" />
              <span className="flex-1 text-zinc-200">{LABEL_FIELDS.find((x) => x.value === f)?.label}</span>
              <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className={`${iconBtn} disabled:opacity-30`}>
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button type="button" aria-label="Move down" disabled={i === l.fields.length - 1} onClick={() => move(i, 1)} className={`${iconBtn} disabled:opacity-30`}>
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          {LABEL_FIELDS.filter((x) => !l.fields.includes(x.value)).map((x) => (
            <label key={x.value} className="flex items-center gap-2 px-3 py-1.5 text-zinc-500 cursor-pointer">
              <input type="checkbox" checked={false} onChange={() => toggle(x.value)} className="accent-indigo-500" />
              {x.label}
            </label>
          ))}
        </div>
      </div>
      <div className="space-y-3">
        <span className="block text-zinc-400">Preview{sample ? ` (${sample.id})` : ""}</span>
        <div className="flex flex-wrap gap-1.5">
          {TAPES.map((t) => (
            <button
              key={t.value}
              type="button"
              onClick={() => setTape(t.value)}
              className={`px-2 py-1 rounded-md border cursor-pointer ${tape === t.value ? "border-indigo-500 bg-indigo-500/15 text-indigo-100" : "border-zinc-700 text-zinc-400"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {sample ? <LabelPreview asset={sample} design={l} tape={tape} /> : <p className="text-zinc-500">Add an asset to see a preview.</p>}
        <p className="text-zinc-500">Saved here, it's the label everyone prints: after a calibration, and from an asset's page.</p>
      </div>
    </div>
  );
}
