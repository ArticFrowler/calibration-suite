import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { AlertTriangle, Truck, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextArea, TextInput } from "./ui/Field";
import * as api from "../data/api";
import { useAssetViews, useDb } from "../data/hooks";
import { sendOutAccreditationWarnings } from "../data/views";
import { formatLocalDate, parseLocalDate, todayLocal } from "../utils/dates";
import { withToast } from "../utils/notify";
import { formatMoney, parseMoney } from "../utils/purchasing";

/**
 * Send assets out to a contractor (D2 row 8, chain 2). Before sending, the accreditation check
 * warns if the contractor doesn't hold (or has let lapse) an accreditation an asset requires;
 * you can still send after ticking that you've seen it.
 */
export function SendOutModal({
  open,
  contractorId: presetContractor,
  assetIds: presetAssets,
  onClose,
}: {
  open: boolean;
  contractorId?: string;
  assetIds?: string[];
  onClose: () => void;
}) {
  const db = useDb();
  const assets = useAssetViews();
  const today = todayLocal();
  const contractors = db.contractors.filter((c) => c.active);

  const [contractorId, setContractorId] = useState(presetContractor ?? contractors[0]?.id ?? "");
  const [chosen, setChosen] = useState<string[]>(presetAssets ?? []);
  const [sentDate, setSentDate] = useState(today);
  const [expectedReturn, setExpectedReturn] = useState(() => {
    const d = parseLocalDate(today)!;
    d.setDate(d.getDate() + db.settings.contractorReturnDays);
    return formatLocalDate(d);
  });
  const [poNumber, setPoNumber] = useState("");
  // Raise a PO with the send-out (Part F step 4): one line per asset, priced from its expected cal price.
  const [raisePo, setRaisePo] = useState(true);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const sym = db.settings.currencySymbol;
  const priceText = (id: string) => prices[id] ?? (() => {
    const a = assets.find((x) => x.id === id);
    return a?.estimatedCostCents !== undefined ? (a.estimatedCostCents / 100).toFixed(2) : "";
  })();
  const priceErrors = raisePo ? chosen.filter((id) => parseMoney(priceText(id)) === null) : [];
  const poTotal = chosen.reduce((n, id) => n + (parseMoney(priceText(id)) ?? 0), 0);
  const [carrier, setCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [notes, setNotes] = useState("");
  const [ack, setAck] = useState(false);
  const [saving, whileBusy] = useBusy();
  const [addId, setAddId] = useState("");

  // Assets that can go: active and in house. Assigned-to-this-contractor ones are offered first.
  const eligible = assets.filter((a) => a.lifecycle === "Active" && a.custody === "In house");
  const suggested = eligible.filter(
    (a) => a.assignedContractorId === contractorId && !chosen.includes(a.id) && a.status !== "In Tolerance"
  );
  const others = eligible.filter((a) => !chosen.includes(a.id));

  const warnings = useMemo(
    () => sendOutAccreditationWarnings(db, contractorId, chosen, sentDate),
    [db, contractorId, chosen, sentDate]
  );

  const submit = () =>
    whileBusy(async () => {
      if (saving || !chosen.length || (warnings.length && !ack) || priceErrors.length) return;
      const so = await withToast(
        api.createSendOut({
          contractorId,
          assetIds: chosen,
          sentDate,
          expectedReturn,
          poNumber: raisePo ? undefined : poNumber,
          carrier,
          tracking,
          notes,
          raisePo: raisePo ? { prices: Object.fromEntries(chosen.map((id) => [id, parseMoney(priceText(id)) ?? 0])) } : undefined,
        }),
        `Sent ${chosen.length} asset${chosen.length === 1 ? "" : "s"} out`
      );
      void so;
      onClose();
    });

  return (
    <Modal open={open} onRequestClose={onClose} size="md" labelledBy="sendout-title">
      <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between">
        <h2 id="sendout-title" className="text-base font-semibold text-zinc-100 flex items-center gap-2">
          <Truck className="w-4 h-4 text-indigo-400" /> Send out for calibration
        </h2>
        <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Field label="Contractor" required>
            <Select value={contractorId} onChange={(e) => { setContractorId(e.target.value); setAck(false); }}>
              {contractors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Sent">
            <TextInput type="date" value={sentDate} onChange={(e) => setSentDate(e.target.value)} className="font-mono" />
          </Field>
          <Field label="Expected back" hint={`Alerts after this date (default ${db.settings.contractorReturnDays} days).`}>
            <TextInput type="date" value={expectedReturn} onChange={(e) => setExpectedReturn(e.target.value)} className="font-mono" />
          </Field>
        </div>

        <div className="space-y-2">
          <span className="block text-zinc-400">Assets ({chosen.length})</span>
          {chosen.map((id) => {
            const a = assets.find((x) => x.id === id);
            return (
              <div key={id} className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800">
                <span>
                  <span className="font-mono text-indigo-400">{id}</span> <span className="text-zinc-200">{a?.name}</span>
                  <span className="text-zinc-500"> · due {a?.dueDate || "—"}</span>
                </span>
                {raisePo && (
                  <label className="ml-auto mr-3 flex items-center gap-1.5 text-zinc-400">
                    {sym}
                    <input
                      aria-label={`Price for ${id}`}
                      inputMode="decimal"
                      value={priceText(id)}
                      placeholder="0.00"
                      onChange={(e) => setPrices((p) => ({ ...p, [id]: e.target.value }))}
                      className={`w-20 h-7 px-2 rounded-md bg-zinc-900 border text-right font-mono text-zinc-100 ${priceErrors.includes(id) ? "border-rose-500/70" : "border-zinc-800"}`}
                    />
                  </label>
                )}
                <button type="button" onClick={() => setChosen((c) => c.filter((x) => x !== id))} className="text-zinc-500 hover:text-rose-400 cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
          {suggested.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-zinc-500">Also due and assigned here:</span>
              {suggested.map((a) => (
                <button key={a.id} type="button" onClick={() => setChosen((c) => [...c, a.id])} className="px-2 py-0.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                  + {a.id}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <Select value={addId} onChange={(e) => setAddId(e.target.value)}>
              <option value="">Add another asset…</option>
              {others.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.id} — {a.name}
                </option>
              ))}
            </Select>
            <button
              type="button"
              disabled={!addId}
              onClick={() => {
                setChosen((c) => [...c, addId]);
                setAddId("");
              }}
              className="shrink-0 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 cursor-pointer"
            >
              Add
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 px-3 py-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800">
          <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
            <input type="checkbox" checked={raisePo} onChange={(e) => setRaisePo(e.target.checked)} className="accent-indigo-500" />
            Raise a purchase order for these
          </label>
          <span className="text-zinc-500">
            {raisePo
              ? `One line per item, ${formatMoney(poTotal, sym)} in all. Checking each item back in receives its line.`
              : "Type your PO number below if it was raised elsewhere."}
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Field label="PO number" hint={raisePo ? "Given when the PO is raised." : undefined}>
            <TextInput value={raisePo ? "" : poNumber} disabled={raisePo} placeholder={raisePo ? "PO-…" : ""} onChange={(e) => setPoNumber(e.target.value)} className="font-mono" />
          </Field>
          <Field label="Carrier">
            <TextInput value={carrier} placeholder="e.g., UPS" onChange={(e) => setCarrier(e.target.value)} />
          </Field>
          <Field label="Tracking number">
            <TextInput value={tracking} onChange={(e) => setTracking(e.target.value)} className="font-mono" />
          </Field>
        </div>
        <Field label="Notes">
          <TextArea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>

        {warnings.length > 0 && (
          <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-500/5 space-y-2">
            {warnings.map((w) => (
              <p key={w} className="flex items-start gap-1.5 text-amber-200">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" /> {w}
              </p>
            ))}
            <label className="flex items-center gap-2 text-zinc-200 cursor-pointer select-none">
              <input type="checkbox" className="accent-amber-500" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              I've checked this and want to send anyway
            </label>
          </div>
        )}
        <p className="text-zinc-500">
          The assets show as "At contractor" until they're received back. A work order is made for this
          batch. When each comes back, its next due date is worked out from the cal date on the cert.
        </p>
      </div>

      <div className="px-6 py-4 border-t border-zinc-800/80 flex justify-end gap-2 text-xs">
        <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          Cancel
        </button>
        <button
          type="button"
          disabled={saving || !chosen.length || !contractorId || (warnings.length > 0 && !ack) || priceErrors.length > 0}
          onClick={() => void submit()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
        >
          <Truck className="w-3.5 h-3.5" /> Send {chosen.length || ""} out
        </button>
      </div>
    </Modal>
  );
}
