import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { Modal } from "./ui/Modal";
import { Field, Select } from "./ui/Field";
import { DueDateStyle } from "../types/metrology";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { previewDueDateStyle } from "../data/views";
import { withToast } from "../utils/notify";

/**
 * Changes the due-date style for a set of assets (D15), with a preview list first.
 * Due dates only ever move earlier or stay, so nothing becomes overdue during the switch.
 */
export function DueDateStyleModal({
  open,
  assetIds,
  scopeLabel,
  onClose,
}: {
  open: boolean;
  assetIds: string[];
  scopeLabel: string;
  onClose: () => void;
}) {
  const db = useDb();
  const [style, setStyle] = useState<DueDateStyle | "">(db.settings.defaultDueDateStyle);
  const [saving, whileBusy] = useBusy();

  const preview = useMemo(
    () => previewDueDateStyle(db, assetIds, style || undefined),
    [db, assetIds, style]
  );
  const moving = preview.filter((p) => p.newDue !== p.oldDue);

  const apply = () =>
    whileBusy(async () => {
      await withToast(
        api.applyDueDateStyle(assetIds, style || undefined),
        `Due-date style set on ${assetIds.length} asset${assetIds.length === 1 ? "" : "s"}`
      );
      onClose();
    });

  return (
    <Modal open={open} onRequestClose={onClose} size="md" labelledBy="style-title">
      <div className="p-5 space-y-4 text-xs flex flex-col min-h-0">
        <div>
          <h2 id="style-title" className="text-sm font-semibold text-zinc-100">
            Due-date style for {scopeLabel}
          </h2>
          <p className="text-zinc-400 mt-1">
            End of week puts due dates on the Friday of that week, end of month on the last day.
            Existing due dates only move earlier, never later.
          </p>
        </div>
        <Field label="New style" className="max-w-xs">
          <Select value={style} onChange={(e) => setStyle(e.target.value as DueDateStyle | "")}>
            <option value="">Default ({db.settings.defaultDueDateStyle})</option>
            <option>Exact day</option>
            <option>End of week</option>
            <option>End of month</option>
          </Select>
        </Field>
        <div className="rounded-lg border border-zinc-800 overflow-hidden min-h-0 flex flex-col">
          <div className="grid grid-cols-12 gap-2 px-3 py-2 bg-zinc-950 text-zinc-500">
            <div className="col-span-3">Asset</div>
            <div className="col-span-5">Description</div>
            <div className="col-span-2">Due now</div>
            <div className="col-span-2">New due</div>
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-zinc-800/70">
            {preview.map((p) => (
              <div key={p.assetId} className="grid grid-cols-12 gap-2 px-3 py-1.5 text-zinc-200">
                <div className="col-span-3 font-mono text-indigo-400">{p.assetId}</div>
                <div className="col-span-5 truncate">{p.name}</div>
                <div className="col-span-2 font-mono">{p.oldDue}</div>
                <div className={`col-span-2 font-mono ${p.newDue !== p.oldDue ? "text-amber-300" : "text-zinc-500"}`}>
                  {p.newDue}
                </div>
              </div>
            ))}
            {preview.length === 0 && <div className="px-3 py-4 text-zinc-500">No assets with a due date.</div>}
          </div>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-zinc-400">
            {moving.length} of {preview.length} due date{preview.length === 1 ? "" : "s"} will move earlier.
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || assetIds.length === 0}
              onClick={() => void apply()}
              className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
            >
              Apply to {assetIds.length}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
