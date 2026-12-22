import { useMemo, useState } from "react";
import { FileDown, Printer, Tag, X } from "lucide-react";
import type { CalibrationAsset, LabelDesign, LabelTape } from "../types/metrology";
import { Modal } from "./ui/Modal";
import { primary, secondary } from "./ui/buttons";
import { useDb } from "../data/hooks";
import { labelHtml, labelLines, layoutLabel, printLabel, saveLabelPdf, TAPES } from "../utils/gaugeLabel";
import { notify } from "../utils/notify";

/** A label as it will print, scaled up for the screen. */
export function LabelPreview({ asset, design, tape }: { asset: CalibrationAsset; design: LabelDesign; tape: LabelTape }) {
  const db = useDb();
  const layout = useMemo(() => layoutLabel(labelLines(db, asset, design), tape, design.lengthIn), [db, asset, design, tape]);
  const zoom = Math.min(2.5, 340 / (layout.widthIn * 96));
  return (
    <div className="space-y-1 max-w-full overflow-x-auto">
      <div className="inline-block rounded-md bg-white shadow ring-1 ring-zinc-700 overflow-hidden" style={{ width: layout.widthIn * 96 * zoom, height: layout.heightIn * 96 * zoom }}>
        <iframe
          title="Label preview"
          srcDoc={labelHtml(layout)}
          style={{ width: layout.widthIn * 96, height: layout.heightIn * 96, transform: `scale(${zoom})`, transformOrigin: "0 0", border: 0, pointerEvents: "none" }}
        />
      </div>
      <p className="text-zinc-500">
        {layout.widthIn.toFixed(2)}" × {layout.heightIn}" · {layout.fontPt} pt text
      </p>
    </div>
  );
}

/**
 * Prints a gauge's label in the lab's design (Settings → Labels) on the tape the technician picks.
 * `asset` should already carry the new calibration and due dates.
 */
export function LabelPrintModal({ asset, onClose }: { asset: CalibrationAsset; onClose: () => void }) {
  const db = useDb();
  const design = db.settings.label;
  const [tape, setTape] = useState<LabelTape>(design.defaultTape);
  const [busy, setBusy] = useState(false);
  const layout = () => layoutLabel(labelLines(db, asset, design), tape, design.lengthIn);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onRequestClose={onClose} size="sm" labelledBy="label-title">
      <div className="p-5 space-y-4 text-xs">
        <div className="flex items-center gap-2">
          <Tag className="w-4 h-4 text-indigo-400" />
          <h2 id="label-title" className="flex-1 text-sm font-semibold text-zinc-100">
            Print a label for {asset.id}
          </h2>
          <button type="button" aria-label="Close" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="space-y-1.5">
          <span className="block text-zinc-400">Tape</span>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Tape size">
            {TAPES.map((t) => (
              <button
                key={t.value}
                type="button"
                role="radio"
                aria-checked={tape === t.value}
                onClick={() => setTape(t.value)}
                className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${tape === t.value ? "border-indigo-500 bg-indigo-500/15 text-indigo-100" : "border-zinc-700 text-zinc-300 hover:border-zinc-500"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <LabelPreview asset={asset} design={design} tape={tape} />
        <p className="text-zinc-500">In the print dialog, pick your Brother printer and the same tape width. The label's look is set for everyone in Settings → Labels.</p>
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => void run(() => saveLabelPdf(layout(), `${asset.id} label`))} className={secondary}>
            <FileDown className="w-3.5 h-3.5" /> Save as PDF
          </button>
          <button type="button" disabled={busy} onClick={() => void run(() => printLabel(layout()))} className={primary}>
            <Printer className="w-3.5 h-3.5" /> Print
          </button>
        </div>
      </div>
    </Modal>
  );
}
