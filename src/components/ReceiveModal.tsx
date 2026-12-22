import { useBusy } from "../hooks/useBusy";
import { useState } from "react";
import { PackageCheck, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { FilePicker, PendingFileRow } from "./ui/FilePicker";
import { Field, Select, TextInput } from "./ui/Field";
import { SendOut } from "../types/metrology";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { validAccreditationIds } from "../data/views";
import { todayLocal } from "../utils/dates";
import { withToast } from "../utils/notify";

/**
 * Receive one asset back from a contractor (D2 rows 8–9). The contractor's certificate becomes a
 * calibration record, so the asset's last cal, due date and status follow it.
 */
export function ReceiveModal({
  sendOut,
  assetId,
  onClose,
}: {
  sendOut: SendOut | null;
  assetId: string | null;
  onClose: () => void;
}) {
  const db = useDb();
  const today = todayLocal();
  const contractor = db.contractors.find((c) => c.id === sendOut?.contractorId);
  const asset = db.assets.find((a) => a.id === assetId);

  const [receivedDate, setReceivedDate] = useState(today);
  const [calDate, setCalDate] = useState(today);
  const [result, setResult] = useState<api.ReceiveInput["result"]>("Pass");
  const [asFound, setAsFound] = useState<api.ReceiveInput["asFoundStatus"]>("In Tolerance");
  const [certNumber, setCertNumber] = useState("");
  const [cost, setCost] = useState(asset?.estimatedCostCents !== undefined ? (asset.estimatedCostCents / 100).toFixed(2) : "");
  // Defaults to the accreditations the contractor held (in date) on the cal date; you confirm.
  const [accIds, setAccIds] = useState<string[]>(() =>
    sendOut ? validAccreditationIds(db, sendOut.contractorId, today) : []
  );
  const [certFile, setCertFile] = useState<File | null>(null);
  const [saving, whileBusy] = useBusy();
  // With a PO, the cost lives on the PO and its invoice; checking in receives the PO line.
  const po = sendOut ? db.purchaseOrders.find((p) => p.status !== "Cancelled" && p.lines.some((l) => l.sendOutId === sendOut.id && l.assetId === assetId)) : undefined;

  if (!sendOut || !assetId) return null;

  const submit = () =>
    whileBusy(async () => {
      if (saving || !calDate) return;
      await withToast(
        api.receiveSendOutLine(sendOut.id, assetId, {
          receivedDate,
          calDate,
          result,
          asFoundStatus: asFound,
          certNumber,
          actualCostCents: !po && cost.trim() ? Math.round(Number(cost) * 100) : undefined,
          accreditationIds: accIds,
          certFile: certFile ?? undefined,
        }),
        `${assetId} received back`
      );
      onClose();
    });

  return (
    <Modal open onRequestClose={onClose} size="md" labelledBy="receive-title">
      <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between">
        <div>
          <span className="text-[0.75rem] font-mono uppercase text-indigo-400">
            {sendOut.number} · {contractor?.name}
          </span>
          <h2 id="receive-title" className="text-base font-semibold text-zinc-100 flex items-center gap-2">
            <PackageCheck className="w-4 h-4 text-indigo-400" /> Receive {assetId} {asset?.name}
          </h2>
        </div>
        <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Field label="Received">
            <TextInput type="date" value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} className="font-mono" />
          </Field>
          <Field label="Calibration date (from the cert)" required>
            <TextInput type="date" value={calDate} onChange={(e) => setCalDate(e.target.value)} className="font-mono" />
          </Field>
          <Field label="Contractor's cert number">
            <TextInput value={certNumber} onChange={(e) => setCertNumber(e.target.value)} className="font-mono" />
          </Field>
          <Field label="As found">
            <Select value={asFound} onChange={(e) => setAsFound(e.target.value as typeof asFound)}>
              <option>In Tolerance</option>
              <option>Out of Tolerance</option>
            </Select>
          </Field>
          <Field label="Result as left">
            <Select value={result} onChange={(e) => setResult(e.target.value as typeof result)}>
              <option>Pass</option>
              <option>Adjusted & Pass</option>
              <option>Fail</option>
            </Select>
          </Field>
          {po ? (
            <Field label="Cost">
              <p className="h-9 flex items-center text-zinc-300">On {po.number}; checking in receives its line.</p>
            </Field>
          ) : (
            <Field label={`Cost (${db.settings.currencySymbol}, optional)`} hint="No PO for this send-out, so the cost is kept here.">
              <TextInput inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} className="font-mono" />
            </Field>
          )}
        </div>

        <div className="space-y-1.5">
          <span className="block text-zinc-400">Calibrated under</span>
          {(contractor?.accreditationsHeld ?? []).length === 0 && (
            <p className="text-zinc-500">The contractor has no accreditations recorded.</p>
          )}
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {(contractor?.accreditationsHeld ?? []).map((h) => {
              const name = db.accreditations.find((a) => a.id === h.accreditationId)?.name ?? h.accreditationId;
              const expired = Boolean(h.expiryDate && h.expiryDate < calDate);
              return (
                <label key={h.accreditationId} className="flex items-center gap-2 text-zinc-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    className="accent-indigo-500"
                    checked={accIds.includes(h.accreditationId)}
                    onChange={(e) =>
                      setAccIds((prev) => (e.target.checked ? [...prev, h.accreditationId] : prev.filter((x) => x !== h.accreditationId)))
                    }
                  />
                  {name}
                  {expired && <span className="text-amber-400">(expired {h.expiryDate})</span>}
                </label>
              );
            })}
          </div>
          {asset?.isStandard && (
            <p className="text-indigo-300">
              {assetId} is a reference standard: whether this cal was done under ISO/IEC 17025 decides if points
              measured with it carry the NIST line on your certificates.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <span className="block text-zinc-400">Contractor's certificate</span>
          {certFile ? (
            <PendingFileRow file={certFile} onRemove={() => setCertFile(null)} />
          ) : (
            <FilePicker accept=".pdf,image/*" label="Choose certificate" hint="PDF or scan; kept with the record" onFiles={(f) => setCertFile(f[0])} />
          )}
        </div>
      </div>

      <div className="px-6 py-4 border-t border-zinc-800/80 flex justify-end gap-2 text-xs">
        <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          Cancel
        </button>
        <button
          type="button"
          disabled={saving || !calDate}
          onClick={() => void submit()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
        >
          <PackageCheck className="w-3.5 h-3.5" /> Receive
        </button>
      </div>
    </Modal>
  );
}
