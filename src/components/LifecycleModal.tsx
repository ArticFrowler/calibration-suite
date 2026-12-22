import { useBusy } from "../hooks/useBusy";
import { useState } from "react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextArea } from "./ui/Field";
import { LifecycleStatus } from "../types/metrology";
import * as api from "../data/api";
import { withToast } from "../utils/notify";
import { useDb } from "../data/hooks";
import { locationTree } from "../data/views";

/**
 * Marks one or more assets inactive / retired / lost / out of service, with a reason (B2).
 * Nothing is deleted: the assets stay in history and show again with "Show inactive".
 */
export function LifecycleModal({
  assetIds,
  onClose,
  onDone,
}: {
  assetIds: string[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const [lifecycle, setLifecycle] = useState<LifecycleStatus>("Inactive");
  const [reason, setReason] = useState("");
  const db = useDb();
  const [storageId, setStorageId] = useState("");
  const storing = lifecycle === "In Storage";
  const [saving, whileBusy] = useBusy();
  const many = assetIds.length > 1;

  const apply = () =>
    whileBusy(async () => {
      if (!reason.trim() || saving || (storing && !storageId)) return;
      await withToast(
        (async () => {
          for (const id of assetIds) await api.setAssetLifecycle(id, lifecycle, reason.trim(), storing ? { storageLocationId: storageId } : {});
        })(),
        `${many ? `${assetIds.length} assets` : assetIds[0]} marked ${lifecycle.toLowerCase()}`
      );
      onDone?.();
      onClose();
    });

  return (
    <Modal open={assetIds.length > 0} onRequestClose={onClose} size="sm" labelledBy="lifecycle-title">
      <div className="p-5 space-y-4 text-xs">
        <div>
          <h2 id="lifecycle-title" className="text-sm font-semibold text-zinc-100">
            Take {many ? `${assetIds.length} assets` : assetIds[0]} out of use
          </h2>
          <p className="text-zinc-400 mt-1">
            Nothing is deleted. {many ? "They" : "It"} drop{many ? "" : "s"} out of due lists and pickers, keep
            {many ? "" : "s"} {many ? "their" : "its"} history, and can be made active again.
          </p>
        </div>
        <Field label="Mark as">
          <Select value={lifecycle} onChange={(e) => setLifecycle(e.target.value as LifecycleStatus)}>
            <option>Inactive</option>
            <option>In Storage</option>
            <option>Out of Service</option>
            <option>Lost</option>
            <option>Retired</option>
          </Select>
        </Field>
        {storing && (
          <Field label="Stored at" required hint="So it can be found when it's needed again. Add places in Settings → Lists.">
            <Select aria-label="Stored at" value={storageId} onChange={(e) => setStorageId(e.target.value)}>
              <option value="">Pick a location…</option>
              {locationTree(db.locations).map(({ loc, label }) => (
                <option key={loc.id} value={loc.id}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Reason" required>
          <TextArea
            rows={3}
            value={reason}
            placeholder={storing ? "e.g., Only used for the annual audit; stored until needed" : "e.g., Broken jaw, replaced by CAL-1042"}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!reason.trim() || saving || (storing && !storageId)}
            onClick={() => void apply()}
            className="px-3.5 py-2 rounded-lg font-medium text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-40 cursor-pointer"
          >
            Mark {lifecycle.toLowerCase()}
          </button>
        </div>
      </div>
    </Modal>
  );
}
