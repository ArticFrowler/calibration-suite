import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextArea } from "./ui/Field";
import * as api from "../data/api";
import { useAssetViews, useDb } from "../data/hooks";
import { withToast } from "../utils/notify";

/** "Add assets" to a contractor: a searchable multi-select of active assets not assigned to it (D2 row 5). */
export function AddAssetsModal({
  contractorId,
  onClose,
}: {
  contractorId: string | null;
  onClose: () => void;
}) {
  const db = useDb();
  const assets = useAssetViews();
  const contractor = db.contractors.find((c) => c.id === contractorId);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return assets
      .filter((a) => a.lifecycle === "Active" && a.assignedContractorId !== contractorId)
      .filter((a) => !t || `${a.id} ${a.name} ${a.model} ${a.serial}`.toLowerCase().includes(t));
  }, [assets, q, contractorId]);

  const save = async () => {
    if (!contractorId || !picked.length || saving) return;
    setSaving(true);
    try {
      await withToast(api.assignAssets(picked, contractorId), `${picked.length} asset(s) assigned to ${contractor?.name}`);
      setPicked([]);
      onClose();
    } catch {
      // Toast shows the error.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={Boolean(contractorId)} onRequestClose={onClose} size="md" labelledBy="add-assets-title">
      <div className="p-5 space-y-3 text-xs flex flex-col min-h-0">
        <h2 id="add-assets-title" className="text-sm font-semibold text-zinc-100">
          Assign assets to {contractor?.name}
        </h2>
        <p className="text-zinc-400">
          Assigning only records who calibrates them. Use Send out when they actually ship.
        </p>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            autoFocus
            value={q}
            placeholder="Search ID, name, model, serial…"
            onChange={(e) => setQ(e.target.value)}
            className="w-full h-9 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
          />
        </div>
        <div className="max-h-80 overflow-y-auto rounded-lg border border-zinc-800 divide-y divide-zinc-800/70">
          {list.map((a) => (
            <label key={a.id} className="flex items-center gap-2 px-3 py-1.5 cursor-pointer hover:bg-zinc-800/40">
              <input
                type="checkbox"
                className="accent-indigo-500"
                checked={picked.includes(a.id)}
                onChange={(e) => setPicked((p) => (e.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id)))}
              />
              <span className="font-mono text-indigo-400">{a.id}</span>
              <span className="text-zinc-200 truncate">{a.name}</span>
              <span className="ml-auto text-zinc-500">{a.calibrationProvider === "External" ? a.contractorName : "In house"}</span>
            </label>
          ))}
          {list.length === 0 && <div className="px-3 py-4 text-zinc-500">No assets to add.</div>}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            disabled={!picked.length || saving}
            onClick={() => void save()}
            className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
          >
            Assign {picked.length || ""}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Move assets in house or to another contractor (D2 rows 6–7). */
export function MoveAssetsModal({ assetIds, onClose, onDone }: { assetIds: string[]; onClose: () => void; onDone?: () => void }) {
  const db = useDb();
  const [target, setTarget] = useState("in-house");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await withToast(
        api.assignAssets(assetIds, target === "in-house" ? undefined : target),
        `${assetIds.length} asset(s) moved ${target === "in-house" ? "in house" : `to ${db.contractors.find((c) => c.id === target)?.name}`}`
      );
      onDone?.();
      onClose();
    } catch {
      // Toast shows the error.
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open={assetIds.length > 0} onRequestClose={onClose} size="sm" labelledBy="move-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="move-title" className="text-sm font-semibold text-zinc-100">
          Move {assetIds.length === 1 ? assetIds[0] : `${assetIds.length} assets`}
        </h2>
        <Field label="Calibrated by">
          <Select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="in-house">In house</option>
            {db.contractors
              .filter((c) => c.active)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void save()}
            className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
          >
            Move
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Asks for a reason, then runs an action (cancel a send-out line, etc.). */
export function ReasonModal({
  open,
  title,
  message,
  confirmLabel,
  onSubmit,
  onClose,
  fieldLabel = "Reason",
  tone = "danger",
  suggestions = [],
  children,
}: {
  open: boolean;
  title: string;
  message?: string;
  confirmLabel: string;
  onSubmit: (reason: string) => Promise<unknown>;
  onClose: () => void;
  fieldLabel?: string;
  /** danger = red button (cancel, remove); primary = accent button (review, confirm). */
  tone?: "danger" | "primary";
  /** Quick picks that fill the box. */
  suggestions?: string[];
  children?: React.ReactNode;
}) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  return (
    <Modal open={open} onRequestClose={onClose} size="sm" labelledBy="reason-title">
      <div className="p-5 space-y-4 text-xs">
        <div>
          <h2 id="reason-title" className="text-sm font-semibold text-zinc-100">
            {title}
          </h2>
          {message && <p className="text-zinc-400 mt-1">{message}</p>}
        </div>
        {children}
        <Field label={fieldLabel} required>
          <TextArea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {suggestions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 -mt-2">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setReason(s)}
                className="px-2 py-1 rounded-md bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
              >
                {s}
              </button>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            disabled={!reason.trim() || saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSubmit(reason.trim());
                setReason("");
                onClose();
              } catch {
                // Caller shows the error.
              } finally {
                setSaving(false);
              }
            }}
            className={`px-3.5 py-2 rounded-lg font-medium text-white disabled:opacity-40 cursor-pointer ${
              tone === "danger" ? "bg-rose-600 hover:bg-rose-500" : "bg-indigo-600 hover:bg-indigo-500"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
