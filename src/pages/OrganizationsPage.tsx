import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  PackageCheck,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Truck,
  XCircle,
} from "lucide-react";
import { Organization, SendOut } from "../types/metrology";
import { OrganizationModal } from "../components/OrganizationModal";
import { StatusBadge } from "../components/StatusBadge";
import { SendOutModal } from "../components/SendOutModal";
import { ReceiveModal } from "../components/ReceiveModal";
import { AddAssetsModal, MoveAssetsModal, ReasonModal } from "../components/AssignAssetsModals";
import { Modal } from "../components/ui/Modal";
import { Field, Select, Toggle } from "../components/ui/Field";
import * as api from "../data/api";
import { ContractorDraft } from "../data/api";
import { useAssetViews, useDb, useToday, useFormatDate } from "../data/hooks";
import { daysBetween } from "../utils/dates";
import { withToast } from "../utils/notify";
import { formatMoney, invoiceDue, poOrderedCents } from "../utils/purchasing";
import { PO_STATUS_TONE } from "../components/PurchaseOrderModal";
import { DUE_TONE, INVOICE_TONE } from "../components/InvoiceModal";
import { getState } from "../data/store";

/**
 * Vendors & Contractors (D2): every outside contractor, the assets each is responsible for,
 * send-outs and returns, and the accreditations they hold.
 */

interface Props {
  onOpenAsset: (assetId: string) => void;
  /** Opens with this contractor selected (e.g. from a bell alert). */
  initialContractorId?: string;
  externalCreateTrigger?: boolean;
  onConsumeCreateTrigger?: () => void;
  onOpenPo: (poId: string) => void;
  onOpenInvoice: (invoiceId: string) => void;
  onNewPo: (vendorId: string) => void;
}


export function OrganizationsPage({ onOpenAsset, initialContractorId, externalCreateTrigger, onConsumeCreateTrigger, onOpenPo, onOpenInvoice, onNewPo }: Props) {
  const db = useDb();
  const fd = useFormatDate();
  const assets = useAssetViews();
  const today = useToday();

  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(initialContractorId ?? "");
  const [tab, setTab] = useState<"assets" | "sendouts" | "purchasing">("assets");
  const vendorPos = db.purchaseOrders.filter((p) => p.vendorId === selectedId);
  const [assetSearch, setAssetSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Organization | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [addAssetsFor, setAddAssetsFor] = useState<string | null>(null);
  const [moveIds, setMoveIds] = useState<string[]>([]);
  const [sendOut, setSendOut] = useState<{ contractorId: string; assetIds: string[] } | null>(null);
  const [receive, setReceive] = useState<{ so: SendOut; assetId: string } | null>(null);
  const [cancelLine, setCancelLine] = useState<{ so: SendOut; assetId: string } | null>(null);
  const [deactivating, setDeactivating] = useState<string | null>(null);
  const [moveTo, setMoveTo] = useState("in-house");

  useEffect(() => {
    if (externalCreateTrigger) {
      setEditing(null);
      setFormKey((k) => k + 1);
      setModalOpen(true);
      onConsumeCreateTrigger?.();
    }
  }, [externalCreateTrigger, onConsumeCreateTrigger]);

  const contractors = useMemo(() => {
    const q = search.trim().toLowerCase();
    return db.contractors
      .filter((c) => c.active || showInactive)
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.accountCode.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [db.contractors, search, showInactive]);

  useEffect(() => {
    if (contractors.length && !contractors.some((c) => c.id === selectedId)) setSelectedId(contractors[0].id);
  }, [contractors, selectedId]);

  const active = contractors.find((c) => c.id === selectedId);
  const accName = (id: string) => db.accreditations.find((a) => a.id === id)?.name ?? id;

  const accStatus = (expiry?: string) => {
    if (!expiry) return null;
    const left = daysBetween(today, expiry);
    if (left === null) return null;
    if (left < 0) return { text: `expired ${expiry}`, tone: "text-rose-400" };
    if (left <= db.settings.accreditationWarnDays) return { text: `expires ${expiry}`, tone: "text-amber-400" };
    return { text: `exp. ${expiry}`, tone: "text-zinc-500" };
  };
  const warningCount = (cId: string) =>
    (db.contractors.find((c) => c.id === cId)?.accreditationsHeld ?? []).filter((h) => {
      const s = accStatus(h.expiryDate);
      return s && s.tone !== "text-zinc-500";
    }).length;

  const assigned = useMemo(() => {
    if (!active) return [];
    const q = assetSearch.trim().toLowerCase();
    return assets
      .filter((a) => a.lifecycle === "Active" && (a.assignedContractorId === active.id || a.custodyContractorId === active.id))
      .filter((a) => !q || `${a.id} ${a.name} ${a.model} ${a.serial}`.toLowerCase().includes(q))
      .sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || ""));
  }, [assets, active, assetSearch]);

  const sendOuts = useMemo(
    () => db.sendOuts.filter((s) => s.contractorId === active?.id).sort((a, b) => b.sentDate.localeCompare(a.sentDate) || b.number.localeCompare(a.number)),
    [db.sendOuts, active]
  );
  const openSendOuts = sendOuts.filter((s) => s.status === "Sent" || s.status === "Partly received");

  useEffect(() => setPicked(new Set()), [selectedId]);

  const pickedIds = [...picked].filter((id) => assigned.some((a) => a.id === id));
  const pickedInHouse = pickedIds.filter((id) => assigned.find((a) => a.id === id)?.custody === "In house");

  const saveContractor = (org: ContractorDraft, isNew: boolean) =>
    withToast(api.saveContractor(org, isNew), isNew ? "Contractor added" : "Contractor saved").then((c) => {
      setSelectedId(c.id);
      return c;
    });

  const assignedCount = (cId: string) => assets.filter((a) => a.lifecycle === "Active" && a.assignedContractorId === cId).length;
  const outCount = (cId: string) => assets.filter((a) => a.custody === "At contractor" && a.custodyContractorId === cId).length;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[17rem_minmax(0,1fr)] gap-5 text-xs">
      {/* Contractor list */}
      <aside className="p-3 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3 h-fit">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            placeholder="Search contractors…"
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
          />
        </div>
        <Toggle checked={showInactive} onChange={setShowInactive} label="Show inactive" />
        <div className="space-y-1">
          {contractors.map((c) => {
            const warn = warningCount(c.id);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedId(c.id)}
                className={`w-full text-left px-3 py-2 rounded-lg border cursor-pointer ${
                  c.id === selectedId ? "bg-zinc-800/80 border-zinc-700" : "border-transparent hover:bg-zinc-800/40"
                } ${c.active ? "" : "opacity-50"}`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-zinc-100 font-medium truncate">{c.name}</span>
                  {warn > 0 && <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
                </span>
                <span className="block text-zinc-500">
                  {assignedCount(c.id)} assigned · {outCount(c.id)} out now{c.active ? "" : " · inactive"}
                </span>
              </button>
            );
          })}
          {contractors.length === 0 && <p className="px-2 py-4 text-zinc-500">No contractors yet. Add one with the button above.</p>}
        </div>
      </aside>

      {/* Detail */}
      {active ? (
        <section className="min-w-0 space-y-4">
          <div className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100">
                  {active.name}
                  {!active.active && <span className="ml-2 text-zinc-500 font-normal">(inactive)</span>}
                </h2>
                <p className="text-zinc-400">
                  {active.accountCode && <span className="font-mono">{active.accountCode} · </span>}
                  {active.vendorKind === "Both" ? "Contractor and supplier" : active.vendorKind} · {active.paymentTerms}
                  {active.contacts.filter((x) => x.active)[0] && (
                    <>
                      {" · "}
                      {active.contacts.filter((x) => x.active)[0].name} ({active.contacts.filter((x) => x.active)[0].email || "no email"})
                    </>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => { setEditing(active); setFormKey((k) => k + 1); setModalOpen(true); }} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </button>
                {active.active ? (
                  <>
                    <button type="button" onClick={() => setAddAssetsFor(active.id)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                      <Plus className="w-3.5 h-3.5" /> Add assets
                    </button>
                    <button type="button" onClick={() => setSendOut({ contractorId: active.id, assetIds: pickedInHouse })} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
                      <Truck className="w-3.5 h-3.5" /> Send out
                    </button>
                    <button type="button" onClick={() => { setMoveTo("in-house"); setDeactivating(active.id); }} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-rose-300 hover:bg-rose-500/10 cursor-pointer">
                      <Ban className="w-3.5 h-3.5" /> Mark inactive
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => withToast(api.setContractorActive(active.id, true), `${active.name} is active again`).catch(() => {})}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-emerald-300 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Make active
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {active.accreditationsHeld.length === 0 && <span className="text-zinc-500">No accreditations recorded.</span>}
              {active.accreditationsHeld.map((h) => {
                const s = accStatus(h.expiryDate);
                return (
                  <span key={h.accreditationId} className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200">
                    {accName(h.accreditationId)}
                    {h.body && <span className="text-zinc-400"> · {h.body}</span>}
                    {h.certNumber && <span className="font-mono text-zinc-400"> #{h.certNumber}</span>}
                    {s && <span className={`ml-1 ${s.tone}`}>· {s.text}</span>}
                  </span>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-1 bg-zinc-900/70 p-1 rounded-lg border border-zinc-800/80 w-fit">
            {(
              [
                ["assets", `Assets (${assigned.length})`],
                ["sendouts", `Send-outs (${openSendOuts.length} open)`],
                ["purchasing", `Orders and invoices (${vendorPos.filter((p) => p.status === "Open" || p.status === "Partly received").length} open)`],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" onClick={() => setTab(id)} className={`px-3 py-1 rounded-md font-medium cursor-pointer ${tab === id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}>
                {label}
              </button>
            ))}
          </div>

          {tab === "assets" && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-64">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input value={assetSearch} placeholder="Filter these assets…" onChange={(e) => setAssetSearch(e.target.value)} className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600" />
                </div>
                {pickedIds.length > 0 && (
                  <>
                    <span className="text-indigo-200">{pickedIds.length} selected</span>
                    <button type="button" disabled={!pickedInHouse.length || !active.active} onClick={() => setSendOut({ contractorId: active.id, assetIds: pickedInHouse })} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer">
                      <Truck className="w-3.5 h-3.5" /> Send out
                    </button>
                    <button type="button" onClick={() => setMoveIds(pickedIds)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-zinc-200 hover:bg-zinc-800 cursor-pointer">
                      <ArrowRightLeft className="w-3.5 h-3.5" /> Move…
                    </button>
                  </>
                )}
              </div>
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-zinc-900/90 text-zinc-400">
                    <tr>
                      <th className="w-8 px-3 py-2">
                        <input
                          type="checkbox"
                          className="accent-indigo-500"
                          checked={assigned.length > 0 && assigned.every((a) => picked.has(a.id))}
                          onChange={(e) => setPicked(e.target.checked ? new Set(assigned.map((a) => a.id)) : new Set())}
                        />
                      </th>
                      {["ID", "Description", "Due", "Status", "Where", "Expected price", "Last price"].map((h) => (
                        <th key={h} className="px-2 py-2 text-left font-medium whitespace-nowrap">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {assigned.map((a) => (
                      <tr key={a.id} onClick={() => onOpenAsset(a.id)} className="cursor-pointer hover:bg-zinc-800/40">
                        <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            className="accent-indigo-500"
                            checked={picked.has(a.id)}
                            onChange={() =>
                              setPicked((p) => {
                                const n = new Set(p);
                                if (n.has(a.id)) n.delete(a.id);
                                else n.add(a.id);
                                return n;
                              })
                            }
                          />
                        </td>
                        <td className="px-2 py-2 font-mono text-indigo-400">{a.id}</td>
                        <td className="px-2 py-2 text-zinc-100">{a.name}</td>
                        <td className="px-2 py-2 font-mono text-zinc-300 whitespace-nowrap">{a.dueDate ? fd(a.dueDate) : "—"}</td>
                        <td className="px-2 py-2"><StatusBadge status={a.status} /></td>
                        <td className="px-2 py-2 text-zinc-300 whitespace-nowrap">{a.custody === "At contractor" ? "At contractor" : "In house"}</td>
                        <td className="px-2 py-2 font-mono text-zinc-400">{moneyOf(a.estimatedCostCents)}</td>
                        <td className="px-2 py-2 font-mono text-zinc-400">{moneyOf(a.actualCostCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {assigned.length === 0 && <div className="p-6 text-center text-zinc-500">No assets assigned. Use "Add assets".</div>}
              </div>
            </div>
          )}

          {tab === "purchasing" && (
            <VendorPurchasing vendorId={active.id} canOrder={active.active} onOpenPo={onOpenPo} onOpenInvoice={onOpenInvoice} onNewPo={() => onNewPo(active.id)} />
          )}

          {tab === "sendouts" && (
            <div className="space-y-3">
              {sendOuts.length === 0 && <div className="p-6 text-center text-zinc-500 rounded-xl border border-zinc-800/80">Nothing sent to {active.name} yet.</div>}
              {sendOuts.map((so) => {
                const late =
                  so.status !== "Received" && so.status !== "Cancelled"
                    ? so.expectedReturn
                      ? daysBetween(so.expectedReturn, today)
                      : (daysBetween(so.sentDate, today) ?? 0) - db.settings.contractorReturnDays
                    : null;
                return (
                  <div key={so.id} className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 overflow-hidden">
                    <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/70">
                      <span className="text-zinc-200">
                        <span className="font-mono text-indigo-400">{so.number}</span> · sent {fd(so.sentDate)}
                        {so.expectedReturn && ` · expected ${fd(so.expectedReturn)}`}
                        {so.poNumber && <span className="font-mono"> · PO {so.poNumber}</span>}
                        {so.carrier && ` · ${so.carrier}${so.tracking ? ` ${so.tracking}` : ""}`}
                      </span>
                      <span className="flex items-center gap-2">
                        {late !== null && late > 0 && <span className="text-orange-400">{late} days late</span>}
                        <span className={`px-2 py-0.5 rounded-full border ${so.status === "Received" ? "border-emerald-500/30 text-emerald-400" : so.status === "Cancelled" ? "border-zinc-700 text-zinc-500" : "border-amber-500/30 text-amber-300"}`}>
                          {so.status}
                        </span>
                      </span>
                    </div>
                    <div className="divide-y divide-zinc-800/70">
                      {so.lines.map((l) => {
                        const a = assets.find((x) => x.id === l.assetId);
                        return (
                          <div key={l.assetId} className="px-4 py-2 flex items-center gap-3">
                            <button type="button" onClick={() => onOpenAsset(l.assetId)} className="flex-1 min-w-0 text-left cursor-pointer">
                              <span className="font-mono text-indigo-400">{l.assetId}</span> <span className="text-zinc-200">{a?.name}</span>
                              <span className="block text-zinc-500">
                                {l.receivedAt
                                  ? `Back ${l.receivedAt} · cal ${l.calDate} · ${l.result}${l.certNumber ? ` · cert ${l.certNumber}` : ""}${l.actualCostCents !== undefined ? ` · ${moneyOf(l.actualCostCents)}` : ""}`
                                  : l.cancelledReason
                                    ? `Cancelled: ${l.cancelledReason}`
                                    : "Out"}
                              </span>
                            </button>
                            {!l.receivedAt && !l.cancelledReason && (
                              <>
                                <button type="button" onClick={() => setReceive({ so, assetId: l.assetId })} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
                                  <PackageCheck className="w-3.5 h-3.5" /> Receive
                                </button>
                                <button type="button" title="Cancel (never shipped, returned without a cal…)" onClick={() => setCancelLine({ so, assetId: l.assetId })} className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-300 hover:bg-zinc-800 cursor-pointer">
                                  <XCircle className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {so.notes && <div className="px-4 py-2 text-zinc-400 border-t border-zinc-800/70">{so.notes}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <div className="p-8 rounded-xl border border-zinc-800/80 text-center text-zinc-500">Select or add a contractor.</div>
      )}

      <OrganizationModal key={formKey} isOpen={modalOpen} initialOrg={editing} onClose={() => setModalOpen(false)} onSave={saveContractor} />
      <AddAssetsModal key={`add-${addAssetsFor}`} contractorId={addAssetsFor} onClose={() => setAddAssetsFor(null)} />
      <MoveAssetsModal assetIds={moveIds} onClose={() => setMoveIds([])} onDone={() => setPicked(new Set())} />
      {sendOut && <SendOutModal open contractorId={sendOut.contractorId} assetIds={sendOut.assetIds} onClose={() => setSendOut(null)} />}
      {receive && <ReceiveModal key={`${receive.so.id}:${receive.assetId}`} sendOut={receive.so} assetId={receive.assetId} onClose={() => setReceive(null)} />}
      <ReasonModal
        open={cancelLine !== null}
        title={`Cancel ${cancelLine?.assetId} on ${cancelLine?.so.number}?`}
        message="It goes back in house without a calibration record."
        confirmLabel="Cancel send-out line"
        onClose={() => setCancelLine(null)}
        onSubmit={(reason) => withToast(api.cancelSendOutLines(cancelLine!.so.id, [cancelLine!.assetId], reason), "Send-out line cancelled")}
      />

      {/* Deactivate: ask where the assigned assets move (D6, I7) */}
      <Modal open={deactivating !== null} onRequestClose={() => setDeactivating(null)} size="sm" labelledBy="deact-title">
        {deactivating && (
          <div className="p-5 space-y-4 text-xs">
            <h2 id="deact-title" className="text-sm font-semibold text-zinc-100">
              Mark {db.contractors.find((c) => c.id === deactivating)?.name} inactive?
            </h2>
            <p className="text-zinc-400">
              It's kept with its history but hidden from pickers. {assignedCount(deactivating)} asset(s) are assigned to it
              {outCount(deactivating) ? `, and ${outCount(deactivating)} are out there now (receive or cancel those first)` : ""}.
            </p>
            {assignedCount(deactivating) > 0 && (
              <Field label="Move its assets to">
                <Select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                  <option value="in-house">In house</option>
                  {db.contractors
                    .filter((c) => c.active && c.id !== deactivating)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeactivating(null)} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
                Cancel
              </button>
              <button
                type="button"
                onClick={() =>
                  withToast(api.setContractorActive(deactivating, false, moveTo), "Contractor marked inactive")
                    .then(() => setDeactivating(null))
                    .catch(() => {})
                }
                className="px-3.5 py-2 rounded-lg font-medium text-white bg-rose-600 hover:bg-rose-500 cursor-pointer"
              >
                Mark inactive
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

/** A vendor's purchase orders and invoices, with what's still owed (Part F). */
const moneyOf = (cents?: number) => (cents === undefined ? "—" : formatMoney(cents, getState().settings.currencySymbol));

function VendorPurchasing({ vendorId, canOrder, onOpenPo, onOpenInvoice, onNewPo }: { vendorId: string; canOrder: boolean; onOpenPo: (id: string) => void; onOpenInvoice: (id: string) => void; onNewPo: () => void }) {
  const db = useDb();
  const fd = useFormatDate();
  const today = useToday();
  const sym = db.settings.currencySymbol;
  const pos = db.purchaseOrders.filter((p) => p.vendorId === vendorId).sort((a, b) => b.orderDate.localeCompare(a.orderDate));
  const invs = db.invoices.filter((i) => i.vendorId === vendorId).sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate));
  const owed = invs.filter((i) => i.status !== "Paid" && i.status !== "Void").reduce((n, i) => n + i.amountCents, 0);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-zinc-400">
          Unpaid: <span className="font-mono text-zinc-100">{formatMoney(owed, sym)}</span>
        </span>
        <span className="flex-1" />
        {canOrder && (
          <button type="button" onClick={onNewPo} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
            <Plus className="w-3.5 h-3.5" /> New purchase order
          </button>
        )}
      </div>
      <div className="grid grid-cols-1 2xl:grid-cols-2 gap-3">
        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 overflow-x-auto">
          <table className="w-full">
            <thead className="bg-zinc-900/90 text-zinc-400 text-left">
              <tr>
                {["PO", "Ordered", "Status", "Total"].map((h) => (
                  <th key={h} className={`px-3 py-2 font-medium ${h === "Total" ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {pos.length === 0 && (
                <tr><td colSpan={4} className="px-3 py-4 text-center text-zinc-500">No purchase orders.</td></tr>
              )}
              {pos.map((p) => (
                <tr key={p.id} onClick={() => onOpenPo(p.id)} className="cursor-pointer hover:bg-zinc-800/40">
                  <td className="px-3 py-2 font-mono text-zinc-200">{p.number}</td>
                  <td className="px-3 py-2">{fd(p.orderDate)}</td>
                  <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-md border ${PO_STATUS_TONE[p.status]}`}>{p.status}</span></td>
                  <td className="px-3 py-2 text-right font-mono">{formatMoney(poOrderedCents(p), sym)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 overflow-x-auto">
          <table className="w-full">
            <thead className="bg-zinc-900/90 text-zinc-400 text-left">
              <tr>
                {["Invoice", "Due", "Status", "Amount"].map((h) => (
                  <th key={h} className={`px-3 py-2 font-medium ${h === "Amount" ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {invs.length === 0 && (
                <tr><td colSpan={4} className="px-3 py-4 text-center text-zinc-500">No invoices.</td></tr>
              )}
              {invs.map((i) => {
                const due = invoiceDue(i, today, db.settings.invoiceDueSoonDays);
                return (
                  <tr key={i.id} onClick={() => onOpenInvoice(i.id)} className="cursor-pointer hover:bg-zinc-800/40">
                    <td className="px-3 py-2 font-mono text-zinc-200">{i.invoiceNumber}</td>
                    <td className={`px-3 py-2 ${DUE_TONE[due] ?? ""}`}>{fd(i.dueDate)}{(due === "Overdue" || due === "Due soon") && ` · ${due.toLowerCase()}`}</td>
                    <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-md border ${INVOICE_TONE[i.status]}`}>{i.status}</span></td>
                    <td className="px-3 py-2 text-right font-mono">{formatMoney(i.amountCents, sym)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
