import { useBusy } from "../hooks/useBusy";
import { useEffect, useMemo, useState } from "react";
import { Ban, CheckCircle2, FileText, PackageCheck, PackagePlus, Plus, ShoppingCart, TriangleAlert, Truck, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextInput } from "./ui/Field";
import { ReasonModal } from "./AssignAssetsModals";
import { useDb, useFormatDate, useToday } from "../data/hooks";
import * as api from "../data/api";
import { PoLineKind, PurchaseOrder } from "../types/metrology";
import { withToast } from "../utils/notify";
import { formatMoney, lineReceivedTotal, lineTotal, matchCheck, parseMoney, poOrderedCents } from "../utils/purchasing";

export type PoTarget = { kind: "existing"; id: string } | { kind: "new"; vendorId?: string; lines?: api.PoLineInput[]; notes?: string };

interface Props {
  target: PoTarget;
  onClose: () => void;
  onCreated?: (po: PurchaseOrder) => void;
  onOpenInvoice: (id: string) => void;
  onNewInvoice: (vendorId: string, poId: string) => void;
  /** "Create asset from this line" (Part F step 9). */
  onCreateAsset: (poId: string, lineId: string) => void;
  /** An outside-cal line is received by checking the asset back in (D2). */
  onCheckIn: (sendOutId: string, assetId: string) => void;
  onOpenAsset: (assetId: string) => void;
}

interface LineDraft {
  id?: string;
  kind: PoLineKind;
  description: string;
  qty: string;
  price: string;
  assetId: string;
  sendOutId?: string;
  replacesAssetId?: string;
}

const KINDS: PoLineKind[] = ["Purchase", "Calibration", "Repair", "Other"];
const cell = "h-8 px-2 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500 disabled:opacity-60";

export const PO_STATUS_TONE: Record<string, string> = {
  Open: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  "Partly received": "bg-amber-500/15 text-amber-300 border-amber-500/30",
  Received: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  Closed: "bg-zinc-700/30 text-zinc-300 border-zinc-600/40",
  Cancelled: "bg-zinc-700/30 text-zinc-500 border-zinc-600/40",
};

/**
 * One purchase order (Part F steps 3, 4, 6, 9): its lines (each optionally for an asset), receiving,
 * its invoices with the match check, and "Create asset from this line" for purchases.
 */
export function PurchaseOrderModal({ target, onClose, onCreated, onOpenInvoice, onNewInvoice, onCreateAsset, onCheckIn, onOpenAsset }: Props) {
  const db = useDb();
  const today = useToday();
  const fd = useFormatDate();
  const sym = db.settings.currencySymbol;
  const m = (c: number) => formatMoney(c, sym);
  const po = target.kind === "existing" ? db.purchaseOrders.find((p) => p.id === target.id) : undefined;
  const isNew = target.kind === "new";
  const locked = po ? po.status === "Closed" || po.status === "Cancelled" : false;

  const toDraft = (l: api.PoLineInput & { id?: string }): LineDraft => ({
    id: l.id,
    kind: l.kind,
    description: l.description,
    qty: String(l.qty),
    price: (l.unitPriceCents / 100).toFixed(2),
    assetId: l.assetId ?? "",
    sendOutId: l.sendOutId,
    replacesAssetId: l.replacesAssetId,
  });
  const startLines = po ? po.lines.map(toDraft) : target.kind === "new" && target.lines?.length ? target.lines.map(toDraft) : [toDraft({ kind: "Purchase", description: "", qty: 1, unitPriceCents: 0 })];
  const [vendorId, setVendorId] = useState(po?.vendorId ?? (target.kind === "new" ? target.vendorId : "") ?? "");
  const [orderDate, setOrderDate] = useState(po?.orderDate ?? today);
  const [notes, setNotes] = useState(po?.notes ?? (target.kind === "new" ? target.notes ?? "" : ""));
  const [lines, setLines] = useState<LineDraft[]>(startLines);
  const [receiving, setReceiving] = useState<Record<string, string>>({});
  const [receiveDate, setReceiveDate] = useState(today);
  const [saving, whileBusy] = useBusy();
  const [closing, setClosing] = useState<"close" | "cancel" | null>(null);

  // A save (or a receive elsewhere) reloads the lines from what's stored.
  useEffect(() => {
    if (!po) return;
    setLines(po.lines.map(toDraft));
    setNotes(po.notes ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [po?.version]);

  const vendors = db.contractors.filter((c) => c.active || c.id === vendorId);
  const vendor = db.contractors.find((c) => c.id === vendorId);
  const assetOptions = useMemo(() => db.assets.map((a) => ({ id: a.id, label: `${a.id} · ${a.name}` })), [db.assets]);
  const invoices = po ? db.invoices.filter((i) => i.purchaseOrderId === po.id) : [];
  const match = po ? matchCheck(po, db.invoices, sym) : null;

  const parsed = lines.map((l) => ({ qty: Number(l.qty), price: parseMoney(l.price) }));
  const lineError = lines.map((l, i) =>
    !l.description.trim() ? "Describe it" : !(parsed[i].qty > 0) ? "Qty?" : parsed[i].price === null || parsed[i].price! < 0 ? "Price?" : l.assetId && !db.assets.some((a) => a.id === l.assetId) ? "Unknown asset" : ""
  );
  const total = parsed.reduce((n, p) => n + (p.qty > 0 && p.price !== null ? Math.round(p.qty * p.price) : 0), 0);
  const asInput = (): (api.PoLineInput & { id?: string })[] =>
    lines.map((l, i) => ({ id: l.id, kind: l.kind, description: l.description, qty: parsed[i].qty, unitPriceCents: parsed[i].price ?? 0, assetId: l.assetId || undefined, sendOutId: l.sendOutId, replacesAssetId: l.replacesAssetId }));
  const dirty = isNew || (po && !locked && (JSON.stringify(lines) !== JSON.stringify(po.lines.map(toDraft)) || (notes.trim() || "") !== (po.notes ?? "")));
  const canSave = !lineError.some(Boolean) && Boolean(vendorId) && lines.length > 0;

  const lineOf = (id?: string) => po?.lines.find((l) => l.id === id);
  const set = (i: number, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const save = () =>
    whileBusy(async () => {
      if (!canSave || saving) return;
      if (isNew) {
        const created = await withToast(api.createPurchaseOrder({ vendorId, orderDate, lines: asInput(), notes }), "Purchase order created");
        onCreated?.(created);
      } else if (po) {
        await withToast(api.updatePurchaseOrder(po.id, { lines: asInput(), notes }), "Purchase order saved");
      }
    });

  const toReceive = Object.entries(receiving)
    .map(([lineId, q]) => ({ lineId, qty: Number(q) }))
    .filter((x) => x.qty > 0);

  return (
    <Modal open onRequestClose={onClose} size="lg" labelledBy="po-title">
      <div className="px-6 py-4 border-b border-zinc-800 flex items-center gap-3 text-xs">
        <ShoppingCart className="w-5 h-5 text-indigo-400" />
        <div className="flex-1 min-w-0">
          <h2 id="po-title" className="text-base font-semibold text-zinc-100 flex items-center gap-2">
            {po ? po.number : "New purchase order"}
            {po && <span className={`px-2 py-0.5 rounded-md border text-[0.75rem] font-medium ${PO_STATUS_TONE[po.status]}`}>{po.status}</span>}
          </h2>
          <p className="text-zinc-500 truncate">
            {po
              ? `${vendor?.name ?? "Vendor"} · ordered ${fd(po.orderDate)} · ${m(poOrderedCents(po))}${po.cancelledReason ? ` · ${po.status === "Cancelled" ? "Cancelled" : "Closed"}: ${po.cancelledReason}` : ""}`
              : "Your order to a vendor. They put its number on their invoice. Record keeping only; nothing is sent or paid from here."}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Field label="Vendor" hint={vendor ? `${vendor.vendorKind} · ${vendor.paymentTerms}` : undefined}>
            <Select value={vendorId} disabled={!isNew} onChange={(e) => setVendorId(e.target.value)} aria-label="Vendor">
              <option value="">Pick a vendor…</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Order date">
            <input type="date" value={orderDate} disabled={!isNew} onChange={(e) => e.target.value && setOrderDate(e.target.value)} className={`${cell} w-full h-9`} />
          </Field>
          <Field label="Notes">
            <TextInput value={notes} disabled={locked} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </Field>
        </div>

        {/* Lines */}
        <div className="rounded-xl border border-zinc-800 overflow-hidden">
          <table className="w-full">
            <thead className="bg-zinc-900/70 text-zinc-400 text-left">
              <tr>
                <th className="px-3 py-2 font-medium w-40">Kind</th>
                <th className="px-3 py-2 font-medium">Description</th>
                <th className="px-3 py-2 font-medium w-48">For asset</th>
                <th className="px-3 py-2 font-medium w-20 text-right">Qty</th>
                <th className="px-3 py-2 font-medium w-28 text-right">Unit price</th>
                <th className="px-3 py-2 font-medium w-28 text-right">Total</th>
                {po && <th className="px-3 py-2 font-medium w-64">Received</th>}
                {!locked && <th className="w-8" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {lines.map((l, i) => {
                const saved = lineOf(l.id);
                const got = saved?.receivedQty ?? 0;
                const frozen = locked || got > 0 || Boolean(l.sendOutId);
                const left = saved ? saved.qty - got : 0;
                const made = saved?.createdAssetIds ?? [];
                return (
                  <tr key={l.id ?? `n${i}`} className="align-top">
                    <td className="px-3 py-2">
                      <select aria-label={`Line ${i + 1} kind`} value={l.kind} disabled={frozen} onChange={(e) => set(i, { kind: e.target.value as PoLineKind })} className={`${cell} w-full`}>
                        {KINDS.map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-3 py-2">
                      <input aria-label={`Line ${i + 1} description`} value={l.description} disabled={frozen} onChange={(e) => set(i, { description: e.target.value })} placeholder="What it's for" className={`${cell} w-full`} />
                      {l.replacesAssetId && <p className="mt-1 text-zinc-500">Replaces {l.replacesAssetId}</p>}
                      {l.sendOutId && <p className="mt-1 text-zinc-500">For send-out {db.sendOuts.find((s) => s.id === l.sendOutId)?.number}</p>}
                      {lineError[i] && <p className="mt-1 text-rose-400">{lineError[i]}</p>}
                    </td>
                    <td className="px-3 py-2">
                      {frozen && l.assetId ? (
                        <button type="button" onClick={() => onOpenAsset(l.assetId)} className="h-8 font-mono text-indigo-300 hover:underline cursor-pointer">
                          {l.assetId}
                        </button>
                      ) : (
                        <>
                          <input
                            aria-label={`Line ${i + 1} asset`}
                            list="po-assets"
                            value={l.assetId}
                            disabled={frozen}
                            onChange={(e) => set(i, { assetId: e.target.value.split(" · ")[0].trim().toUpperCase() })}
                            placeholder={l.kind === "Purchase" ? "Made on receipt" : "Asset ID"}
                            className={`${cell} w-full font-mono`}
                          />
                        </>
                      )}
                      {made.length > 0 && (
                        <p className="mt-1 text-zinc-400">
                          Made:{" "}
                          {made.map((id) => (
                            <button key={id} type="button" onClick={() => onOpenAsset(id)} className="font-mono text-indigo-300 hover:underline mr-1.5 cursor-pointer">
                              {id}
                            </button>
                          ))}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={l.qty} disabled={frozen} onChange={(e) => set(i, { qty: e.target.value })} className={`${cell} w-16 text-right font-mono`} />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <input aria-label={`Line ${i + 1} unit price`} inputMode="decimal" value={l.price} disabled={frozen} onChange={(e) => set(i, { price: e.target.value })} className={`${cell} w-24 text-right font-mono`} />
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-zinc-200 pt-3.5">
                      {parsed[i].qty > 0 && parsed[i].price !== null ? m(lineTotal({ qty: parsed[i].qty, unitPriceCents: parsed[i].price! })) : "—"}
                    </td>
                    {po && (
                      <td className="px-3 py-2">
                        {saved ? (
                          <div className="space-y-1.5">
                            <span className={got >= saved.qty ? "text-emerald-300" : got > 0 ? "text-amber-300" : "text-zinc-400"}>
                              {got} of {saved.qty}
                              {saved.receivedAt ? ` · ${fd(saved.receivedAt)}` : ""}
                              {got > 0 ? ` · ${m(lineReceivedTotal(saved))}` : ""}
                            </span>
                            {left > 0 && !locked && saved.sendOutId && saved.assetId && (
                              <button
                                type="button"
                                onClick={() => onCheckIn(saved.sendOutId!, saved.assetId!)}
                                className="flex items-center gap-1 text-indigo-300 hover:text-indigo-200 cursor-pointer"
                              >
                                <Truck className="w-3.5 h-3.5" /> Arrives when {saved.assetId} is checked in
                              </button>
                            )}
                            {left > 0 && !locked && !saved.sendOutId && (
                              <label className="flex items-center gap-1.5 text-zinc-300">
                                Receive
                                <input
                                  aria-label={`Receive line ${i + 1}`}
                                  inputMode="numeric"
                                  value={receiving[saved.id] ?? ""}
                                  placeholder="0"
                                  onChange={(e) => setReceiving((r) => ({ ...r, [saved.id]: e.target.value }))}
                                  className={`${cell} w-14 text-right font-mono`}
                                />
                                <button type="button" onClick={() => setReceiving((r) => ({ ...r, [saved.id]: String(left) }))} className="text-indigo-300 hover:text-indigo-200 cursor-pointer">
                                  all {left}
                                </button>
                              </label>
                            )}
                            {saved.kind === "Purchase" && got > made.length && (
                              <button
                                type="button"
                                onClick={() => onCreateAsset(po.id, saved.id)}
                                className="flex items-center gap-1 px-2 py-1 rounded-md bg-indigo-600/90 hover:bg-indigo-500 text-white cursor-pointer"
                              >
                                <PackagePlus className="w-3.5 h-3.5" /> Create asset from this line{got - made.length > 1 ? ` (${got - made.length} left)` : ""}
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-zinc-500">New line</span>
                        )}
                      </td>
                    )}
                    {!locked && (
                      <td className="px-1 py-2">
                        {!frozen && lines.length > 1 && (
                          <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="p-1.5 rounded text-zinc-500 hover:text-rose-300 cursor-pointer">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="bg-zinc-900/40">
              <tr>
                <td colSpan={5} className="px-3 py-2">
                  {!locked && (
                    <button
                      type="button"
                      onClick={() => setLines((ls) => [...ls, { kind: "Purchase", description: "", qty: "1", price: "0.00", assetId: "" }])}
                      className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add a line
                    </button>
                  )}
                </td>
                <td className="px-3 py-2 text-right font-mono font-semibold text-zinc-100">{m(total)}</td>
                <td colSpan={po ? 2 : 1} />
              </tr>
            </tfoot>
          </table>
          <datalist id="po-assets">
            {assetOptions.map((o) => (
              <option key={o.id} value={o.label} />
            ))}
          </datalist>
        </div>

        {po && !locked && toReceive.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 px-4 py-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
            <PackageCheck className="w-4 h-4 text-emerald-300" />
            <span className="text-zinc-200">
              Receive {toReceive.reduce((n, x) => n + x.qty, 0)} item{toReceive.reduce((n, x) => n + x.qty, 0) === 1 ? "" : "s"} on
            </span>
            <input type="date" aria-label="Received on" value={receiveDate} onChange={(e) => e.target.value && setReceiveDate(e.target.value)} className={`${cell} h-8`} />
            <span className="flex-1" />
            <button
              type="button"
              disabled={Boolean(dirty)}
              title={dirty ? "Save your line changes first" : undefined}
              onClick={() =>
                withToast(api.receivePurchaseOrder(po.id, toReceive, receiveDate), "Received")
                  .then(() => setReceiving({}))
                  .catch(() => {})
              }
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-40 cursor-pointer"
            >
              Receive
            </button>
          </div>
        )}

        {/* Invoices and the match check */}
        {po && (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_22rem] gap-4">
            <div className="rounded-xl border border-zinc-800">
              <div className="px-4 py-2.5 flex items-center justify-between border-b border-zinc-800 bg-zinc-900/60">
                <span className="font-semibold text-zinc-200">Invoices ({invoices.length})</span>
                {po.status !== "Cancelled" && (
                  <button type="button" onClick={() => onNewInvoice(po.vendorId, po.id)} className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 cursor-pointer">
                    <Plus className="w-3.5 h-3.5" /> Add invoice
                  </button>
                )}
              </div>
              {invoices.length === 0 ? (
                <p className="px-4 py-4 text-zinc-500">No invoices yet.</p>
              ) : (
                invoices.map((inv) => (
                  <button
                    key={inv.id}
                    type="button"
                    onClick={() => onOpenInvoice(inv.id)}
                    className={`w-full px-4 py-2 flex items-center gap-3 text-left hover:bg-zinc-800/40 border-b border-zinc-800/60 last:border-0 cursor-pointer ${inv.status === "Void" ? "opacity-50" : ""}`}
                  >
                    <FileText className="w-3.5 h-3.5 text-zinc-500" />
                    <span className="font-mono text-indigo-300">{inv.invoiceNumber}</span>
                    <span className="text-zinc-400">{fd(inv.invoiceDate)}</span>
                    <span className="flex-1" />
                    <span className="font-mono text-zinc-200">{m(inv.amountCents)}</span>
                    <span className="w-20 text-right text-zinc-300">{inv.status}</span>
                  </button>
                ))
              )}
            </div>
            {match && <MatchPanel match={match} money={m} />}
          </div>
        )}
      </div>

      <div className="px-6 py-3 border-t border-zinc-800 flex items-center justify-between text-xs">
        <div className="flex gap-2">
          {po && !locked && po.lines.every((l) => l.receivedQty === 0) && (
            <button type="button" onClick={() => setClosing("cancel")} className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-rose-300 hover:bg-rose-500/10 cursor-pointer">
              <Ban className="w-3.5 h-3.5" /> Cancel PO
            </button>
          )}
          {po && !locked && po.lines.some((l) => l.receivedQty > 0) && po.status !== "Received" && (
            <button type="button" onClick={() => setClosing("close")} className="px-3 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
              Close PO (nothing more to come)
            </button>
          )}
          {po?.status === "Received" && (
            <button type="button" onClick={() => setClosing("close")} className="px-3 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
              Close PO
            </button>
          )}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            {dirty && po ? "Discard changes" : "Close"}
          </button>
          {dirty && (
            <button
              type="button"
              disabled={!canSave || saving}
              onClick={save}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer"
            >
              {isNew ? "Create purchase order" : "Save changes"}
            </button>
          )}
        </div>
      </div>

      <ReasonModal
        open={closing !== null}
        title={closing === "cancel" ? `Cancel ${po?.number}?` : `Close ${po?.number}?`}
        message={
          closing === "cancel"
            ? "It stays in the records, marked cancelled."
            : "Nothing more is expected on it (a short shipment accepted, or done). What arrived and its invoices stay."
        }
        confirmLabel={closing === "cancel" ? "Cancel PO" : "Close PO"}
        tone={closing === "cancel" ? "danger" : "primary"}
        onClose={() => setClosing(null)}
        onSubmit={(reason) =>
          closing === "cancel"
            ? withToast(api.cancelPurchaseOrder(po!.id, reason), `${po!.number} cancelled`)
            : withToast(api.closePurchaseOrder(po!.id, reason), `${po!.number} closed`)
        }
      />
    </Modal>
  );
}

/** Ordered, received and invoiced side by side: green when the invoices match what arrived. */
export function MatchPanel({ match, money }: { match: ReturnType<typeof matchCheck>; money: (c: number) => string }) {
  const tone = match.invoiced === 0 ? "border-zinc-800" : match.agrees ? "border-emerald-500/40 bg-emerald-500/5" : "border-amber-500/40 bg-amber-500/5";
  return (
    <div className={`rounded-xl border p-4 space-y-3 ${tone}`}>
      <div className="flex items-center gap-2 font-semibold text-zinc-200">
        {match.invoiced === 0 ? null : match.agrees ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <TriangleAlert className="w-4 h-4 text-amber-400" />}
        Match check
      </div>
      <div className="grid grid-cols-3 gap-2 text-center">
        {(
          [
            ["Ordered", match.ordered],
            ["Received", match.received],
            ["Invoiced", match.invoiced],
          ] as [string, number][]
        ).map(([k, v]) => (
          <div key={k} className="rounded-lg bg-zinc-950/60 border border-zinc-800 py-2">
            <div className="text-zinc-500">{k}</div>
            <div className="font-mono text-zinc-100">{money(v)}</div>
          </div>
        ))}
      </div>
      <p className={match.invoiced === 0 ? "text-zinc-500" : match.agrees ? "text-emerald-300" : "text-amber-300"}>
        {match.agrees ? "The invoices match what was received." : match.message}
      </p>
    </div>
  );
}
