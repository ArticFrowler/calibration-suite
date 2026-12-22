import { useBusy } from "../hooks/useBusy";
import { useState } from "react";
import { Replace, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextInput } from "./ui/Field";
import { useDb, useToday } from "../data/hooks";
import * as api from "../data/api";
import { PurchaseOrder } from "../types/metrology";
import { withToast } from "../utils/notify";
import { formatMoney, parseMoney } from "../utils/purchasing";

/**
 * Replace a broken asset (Part F step 9): it's retired with the reason, and a PO is raised for the
 * new one. When the PO line is received, "Create asset from this line" makes the replacement,
 * prefilled from this one, and links the two.
 */
export function ReplaceAssetModal({ assetId, onClose, onDone }: { assetId: string; onClose: () => void; onDone: (po: PurchaseOrder) => void }) {
  const db = useDb();
  const today = useToday();
  const asset = db.assets.find((a) => a.id === assetId);
  // Suppliers first; the vendor it was last bought from, if any, preselected.
  const vendors = db.contractors.filter((c) => c.active).sort((a, b) => Number(a.vendorKind === "Cal contractor") - Number(b.vendorKind === "Cal contractor") || a.name.localeCompare(b.name));
  const lastFrom = db.purchaseOrders.find((p) => p.lines.some((l) => l.kind === "Purchase" && l.description.includes(asset?.model ?? "\u0000")));
  const lastPrice = lastFrom?.lines.find((l) => l.kind === "Purchase" && l.description.includes(asset?.model ?? "\u0000"))?.unitPriceCents;
  const [reason, setReason] = useState("");
  const [vendorId, setVendorId] = useState(lastFrom?.vendorId ?? vendors[0]?.id ?? "");
  const [description, setDescription] = useState(asset ? `${asset.manufacturer} ${asset.model} ${asset.name}`.replace(/\s+/g, " ").trim() : "");
  const [price, setPrice] = useState(lastPrice !== undefined ? (lastPrice / 100).toFixed(2) : "");
  const [orderDate, setOrderDate] = useState(today);
  const [saving, whileBusy] = useBusy();
  if (!asset) return null;
  const cents = parseMoney(price);
  const error = !reason.trim() ? "Say why it's being replaced." : !vendorId ? "Pick a vendor." : !description.trim() ? "Describe the new item." : cents === null ? "Enter the price." : "";

  const submit = () =>
    whileBusy(async () => {
      if (error || saving) return;
      const po = await withToast(api.replaceAsset(assetId, { reason, vendorId, orderDate, description, unitPriceCents: cents! }), `${assetId} retired; replacement ordered`);
      onDone(po);
    });

  return (
    <Modal open onRequestClose={onClose} size="md" labelledBy="replace-title">
      <div className="px-6 py-4 border-b border-zinc-800 flex items-center gap-3 text-xs">
        <Replace className="w-5 h-5 text-indigo-400" />
        <div className="flex-1">
          <h2 id="replace-title" className="text-base font-semibold text-zinc-100">
            Replace {asset.id} {asset.name}
          </h2>
          <p className="text-zinc-500">It's marked Retired with your reason and kept in the records. A purchase order is raised for the new one.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-6 space-y-4 text-xs">
        <Field label="Why it's being replaced">
          <TextInput value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Dropped, jaws bent; failed cal, can't be adjusted" />
        </Field>
        <div className="flex flex-wrap gap-1.5 -mt-2">
          {["Damaged beyond repair", "Failed calibration, can't be adjusted", "Worn out", "Lost"].map((r) => (
            <button key={r} type="button" onClick={() => setReason(r)} className="px-2 py-1 rounded-md bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 cursor-pointer">
              {r}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Buy from">
            <Select value={vendorId} onChange={(e) => setVendorId(e.target.value)} aria-label="Vendor">
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.vendorKind === "Both" ? "contractor and supplier" : v.vendorKind.toLowerCase()})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Order date">
            <input type="date" aria-label="Order date" value={orderDate} onChange={(e) => e.target.value && setOrderDate(e.target.value)} className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" />
          </Field>
          <Field label="New item">
            <TextInput value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Field label={`Price (${db.settings.currencySymbol})`} hint={lastPrice !== undefined ? `Last bought for ${formatMoney(lastPrice, db.settings.currencySymbol)}` : undefined}>
            <TextInput inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0.00" className="font-mono" />
          </Field>
        </div>
        {error && <p className="text-zinc-500">{error}</p>}
      </div>
      <div className="px-6 py-3 border-t border-zinc-800 flex justify-end gap-2 text-xs">
        <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
          Cancel
        </button>
        <button type="button" disabled={Boolean(error) || saving} onClick={submit} className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer">
          Retire and order the replacement
        </button>
      </div>
    </Modal>
  );
}
