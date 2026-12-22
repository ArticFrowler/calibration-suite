import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { Ban, CheckCircle2, CircleDollarSign, FileText, Pencil, TriangleAlert, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextInput } from "./ui/Field";
import { FilePicker, AttachmentLink } from "./ui/FilePicker";
import { useDb, useFormatDate, useToday } from "../data/hooks";
import * as api from "../data/api";
import { Invoice, InvoiceStatus } from "../types/metrology";
import { withToast } from "../utils/notify";
import { INVOICE_NEXT, dueDateFromTerms, formatMoney, invoiceDue, matchCheck, parseMoney, poOrderedCents } from "../utils/purchasing";
import { MatchPanel } from "./PurchaseOrderModal";

export type InvoiceTarget = { kind: "existing"; id: string } | { kind: "new"; vendorId?: string; poId?: string };

interface Props {
  target: InvoiceTarget;
  onClose: () => void;
  onCreated?: (inv: Invoice) => void;
  onOpenPo: (id: string) => void;
}

export const INVOICE_TONE: Record<string, string> = {
  Received: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  Approved: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  Paid: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  Disputed: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  Void: "bg-zinc-700/30 text-zinc-500 border-zinc-600/40",
};

export const DUE_TONE: Record<string, string> = {
  Overdue: "text-rose-400",
  "Due soon": "text-amber-300",
  "Not due": "text-zinc-300",
  Paid: "text-emerald-300",
  Void: "text-zinc-500",
};

const inputCls = "w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500 disabled:opacity-60";

/**
 * A vendor's invoice (Part F steps 5-7): record it against its PO with the PDF, see the match check,
 * and move it along: Received → Approved → Paid, or Disputed, or Void. Every change is logged.
 */
export function InvoiceModal({ target, onClose, onCreated, onOpenPo }: Props) {
  const db = useDb();
  const today = useToday();
  const fd = useFormatDate();
  const sym = db.settings.currencySymbol;
  const m = (c: number) => formatMoney(c, sym);
  const inv = target.kind === "existing" ? db.invoices.find((i) => i.id === target.id) : undefined;
  const isNew = !inv;

  const [editing, setEditing] = useState(isNew);
  const [vendorId, setVendorId] = useState(inv?.vendorId ?? (target.kind === "new" ? target.vendorId ?? "" : ""));
  const [poId, setPoId] = useState(inv?.purchaseOrderId ?? (target.kind === "new" ? target.poId ?? "" : ""));
  const [number, setNumber] = useState(inv?.invoiceNumber ?? "");
  const [date, setDate] = useState(inv?.invoiceDate ?? today);
  const [due, setDue] = useState(inv?.dueDate ?? "");
  const [amount, setAmount] = useState(inv ? (inv.amountCents / 100).toFixed(2) : "");
  const [notes, setNotes] = useState(inv?.notes ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [saving, whileBusy] = useBusy();
  const [action, setAction] = useState<InvoiceStatus | null>(null);
  const [paidDate, setPaidDate] = useState(today);
  const [ref, setRef] = useState("");
  const [note, setNote] = useState("");

  const vendor = db.contractors.find((c) => c.id === vendorId);
  const vendorPos = db.purchaseOrders.filter((p) => p.vendorId === vendorId && p.status !== "Cancelled").sort((a, b) => b.orderDate.localeCompare(a.orderDate));
  const po = db.purchaseOrders.find((p) => p.id === poId);
  const autoDue = vendor && date ? dueDateFromTerms(date, vendor.paymentTerms) : "";
  const cents = parseMoney(amount);
  const file0 = inv ? db.attachments.find((a) => a.active && a.owner.type === "Invoice" && a.owner.id === inv.id) : undefined;

  // Match check, with this (new or edited) amount in place of the saved one.
  const match = useMemo(() => {
    if (!po) return null;
    const others = db.invoices.filter((i) => i.id !== inv?.id);
    const self = cents && cents > 0 ? [{ ...(inv ?? ({} as Invoice)), id: inv?.id ?? "draft", purchaseOrderId: po.id, amountCents: cents, status: inv?.status ?? "Received", active: true } as Invoice] : [];
    return matchCheck(po, [...others, ...self], sym);
  }, [po, db.invoices, inv, cents, sym]);

  const error = !vendorId
    ? "Pick the vendor."
    : !number.trim()
      ? "Enter their invoice number."
      : !date
        ? "Enter the invoice date."
        : cents === null || cents <= 0
          ? "Enter the amount."
          : (due || autoDue) < date
            ? "The due date can't be before the invoice date."
            : "";

  const save = () =>
    whileBusy(async () => {
      if (error || saving) return;
      if (isNew) {
        const created = await withToast(
          api.createInvoice({ vendorId, purchaseOrderId: poId || undefined, invoiceNumber: number, invoiceDate: date, dueDate: due || undefined, amountCents: cents!, notes }, file ?? undefined),
          "Invoice recorded"
        );
        onCreated?.(created);
      } else {
        await withToast(
          api.updateInvoice(inv!.id, { invoiceNumber: number.trim(), invoiceDate: date, dueDate: due || autoDue, amountCents: cents!, purchaseOrderId: poId || undefined, notes: notes.trim() || undefined }),
          "Invoice saved"
        );
        if (file) await withToast(api.addAttachment({ type: "Invoice", id: inv!.id }, file, "Invoice"), "File added");
        setFile(null);
        setEditing(false);
      }
    });

  const doAction = async () => {
    if (!inv || !action) return;
    try {
      await withToast(
        api.setInvoiceStatus(inv.id, action, { paidDate, paymentRef: ref, note }),
        action === "Received" ? "Dispute resolved" : action === "Paid" ? "Marked paid" : `Marked ${action.toLowerCase()}`
      );
      setAction(null);
      setNote("");
      setRef("");
    } catch {
      // toast shown
    }
  };

  const dueState = inv ? invoiceDue(inv, today, db.settings.invoiceDueSoonDays) : null;
  const actionLabel: Record<InvoiceStatus, string> = { Approved: "Approve", Paid: "Mark paid", Disputed: "Dispute", Received: "Resolve dispute", Void: "Void" };

  return (
    <Modal open onRequestClose={onClose} size="lg" labelledBy="inv-title">
      <div className="px-6 py-4 border-b border-zinc-800 flex items-center gap-3 text-xs">
        <FileText className="w-5 h-5 text-indigo-400" />
        <div className="flex-1 min-w-0">
          <h2 id="inv-title" className="text-base font-semibold text-zinc-100 flex items-center gap-2">
            {inv ? `Invoice ${inv.invoiceNumber}` : "Record an invoice"}
            {inv && <span className={`px-2 py-0.5 rounded-md border text-[0.75rem] font-medium ${INVOICE_TONE[inv.status]}`}>{inv.status}</span>}
          </h2>
          <p className="text-zinc-500 truncate">
            {inv
              ? `${vendor?.name ?? ""} · ${m(inv.amountCents)} · due ${fd(inv.dueDate)}`
              : "The vendor's bill. Record keeping only: nothing is paid from here."}
            {dueState && (dueState === "Overdue" || dueState === "Due soon") && <span className={`ml-2 ${DUE_TONE[dueState]}`}>{dueState}</span>}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_22rem] gap-6 text-xs">
        <div className="space-y-4">
          {editing ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Field label="Vendor" hint={vendor ? `${vendor.paymentTerms}` : undefined}>
                  <Select
                    aria-label="Vendor"
                    value={vendorId}
                    disabled={!isNew}
                    onChange={(e) => {
                      setVendorId(e.target.value);
                      setPoId("");
                    }}
                  >
                    <option value="">Pick a vendor…</option>
                    {db.contractors
                      .filter((c) => c.active || c.id === vendorId)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </Select>
                </Field>
                <Field label="Purchase order" hint="Optional, but needed for the match check.">
                  <Select aria-label="Purchase order" value={poId} disabled={!vendorId} onChange={(e) => setPoId(e.target.value)}>
                    <option value="">No PO</option>
                    {vendorPos.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.number} · {m(poOrderedCents(p))} · {p.status}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Their invoice number">
                  <TextInput value={number} onChange={(e) => setNumber(e.target.value)} placeholder="e.g. INV-55810" className="font-mono" />
                </Field>
                <Field label={`Amount (${sym})`}>
                  <TextInput inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className="font-mono" />
                </Field>
                <Field label="Invoice date">
                  <input type="date" aria-label="Invoice date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
                </Field>
                <Field
                  label="Due"
                  hint={
                    due && due !== autoDue ? (
                      <button type="button" onClick={() => setDue("")} className="text-indigo-300 hover:underline cursor-pointer">
                        Use the terms ({vendor?.paymentTerms}: {fd(autoDue)})
                      </button>
                    ) : vendor ? (
                      `From ${vendor.paymentTerms}`
                    ) : undefined
                  }
                >
                  <input type="date" aria-label="Due date" value={due || autoDue} onChange={(e) => setDue(e.target.value)} className={inputCls} />
                </Field>
              </div>
              <Field label="Notes">
                <TextInput value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              </Field>
              <div className="space-y-1.5">
                <span className="block text-zinc-400">The vendor's invoice (PDF or image)</span>
                {file ? (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800">
                    <FileText className="w-3.5 h-3.5 text-zinc-400" />
                    <span className="flex-1 truncate text-zinc-200">{file.name}</span>
                    <button type="button" onClick={() => setFile(null)} aria-label="Remove file" className="text-zinc-500 hover:text-rose-300 cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <FilePicker compact accept="application/pdf,image/*" onFiles={(f) => setFile(f[0] ?? null)} label="Choose the file" />
                )}
                {file0 && <AttachmentLink attachment={file0} />}
              </div>
              {error && <p className="text-rose-300">{error}</p>}
            </>
          ) : (
            inv && (
              <>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                  {(
                    [
                      ["Vendor", vendor?.name ?? "—"],
                      ["Invoice date", fd(inv.invoiceDate)],
                      ["Due", <span className={dueState ? DUE_TONE[dueState] : ""}>{fd(inv.dueDate)}</span>],
                      ["Amount", <span className="font-mono">{m(inv.amountCents)}</span>],
                      [
                        "Purchase order",
                        po ? (
                          <button type="button" onClick={() => onOpenPo(po.id)} className="font-mono text-indigo-300 hover:underline cursor-pointer">
                            {po.number}
                          </button>
                        ) : (
                          "None"
                        ),
                      ],
                      ["Approved", inv.approvedAt ? `${fd(inv.approvedAt)} by ${db.users.find((u) => u.id === inv.approvedBy)?.name ?? "—"}` : "—"],
                      ...(inv.paidDate ? ([["Paid", `${fd(inv.paidDate)}${inv.paymentRef ? ` · ${inv.paymentRef}` : ""}`]] as [string, React.ReactNode][]) : []),
                    ] as [string, React.ReactNode][]
                  ).map(([k, v]) => (
                    <div key={k} className="rounded-lg bg-zinc-900/60 border border-zinc-800 px-3 py-2">
                      <div className="text-zinc-500">{k}</div>
                      <div className="text-zinc-100 mt-0.5">{v}</div>
                    </div>
                  ))}
                </div>
                {inv.disputeNote && (
                  <p className="flex items-start gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200">
                    <TriangleAlert className="w-4 h-4 shrink-0" /> Disputed: {inv.disputeNote}
                  </p>
                )}
                {inv.voidReason && <p className="px-3 py-2 rounded-lg bg-zinc-800/60 text-zinc-400">Void: {inv.voidReason}</p>}
                {inv.notes && <p className="text-zinc-300">{inv.notes}</p>}
                <div className="space-y-1.5">
                  <span className="block text-zinc-400">File</span>
                  {file0 ? <AttachmentLink attachment={file0} /> : <p className="text-zinc-500">No file attached.</p>}
                </div>

                {/* Status actions */}
                {INVOICE_NEXT[inv.status].length > 0 && (
                  <div className="space-y-3 pt-2 border-t border-zinc-800">
                    <div className="flex flex-wrap gap-2">
                      {INVOICE_NEXT[inv.status].map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setAction(action === s ? null : s)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg cursor-pointer ${
                            action === s
                              ? "bg-zinc-700 text-zinc-100"
                              : s === "Void"
                                ? "text-rose-300 hover:bg-rose-500/10"
                                : s === "Disputed"
                                  ? "bg-zinc-800 hover:bg-zinc-700 text-amber-200"
                                  : "bg-indigo-600 hover:bg-indigo-500 text-white"
                          }`}
                        >
                          {s === "Paid" ? <CircleDollarSign className="w-3.5 h-3.5" /> : s === "Approved" ? <CheckCircle2 className="w-3.5 h-3.5" /> : s === "Void" ? <Ban className="w-3.5 h-3.5" /> : null}
                          {actionLabel[s]}
                        </button>
                      ))}
                      {(inv.status === "Received" || inv.status === "Disputed") && (
                        <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
                          <Pencil className="w-3.5 h-3.5" /> Correct details
                        </button>
                      )}
                    </div>
                    {action && (
                      <div className="flex flex-wrap items-end gap-3 p-3 rounded-lg bg-zinc-900/70 border border-zinc-800">
                        {action === "Paid" && (
                          <>
                            <Field label="Paid on">
                              <input type="date" aria-label="Paid on" value={paidDate} onChange={(e) => setPaidDate(e.target.value)} className={`${inputCls} w-44`} />
                            </Field>
                            <Field label="Reference (optional)">
                              <TextInput value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Check no., transfer ref…" className="w-56" />
                            </Field>
                          </>
                        )}
                        {(action === "Disputed" || action === "Void" || action === "Received") && (
                          <Field label={action === "Disputed" ? "What's wrong" : action === "Void" ? "Why it's void" : "How it was resolved (optional)"} className="flex-1 min-w-64">
                            <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder={action === "Disputed" ? "Billed for 2, only 1 arrived" : ""} />
                          </Field>
                        )}
                        {action === "Approved" && <p className="flex-1 text-zinc-300">Approve {m(inv.amountCents)} to {vendor?.name} for payment.</p>}
                        <button
                          type="button"
                          onClick={doAction}
                          disabled={(action === "Disputed" || action === "Void") && !note.trim()}
                          className={`px-3.5 py-2 rounded-lg text-white font-medium disabled:opacity-40 cursor-pointer ${action === "Void" ? "bg-rose-600 hover:bg-rose-500" : "bg-indigo-600 hover:bg-indigo-500"}`}
                        >
                          {actionLabel[action]}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )
          )}
        </div>

        <div className="space-y-3">
          {match ? (
            <MatchPanel match={match} money={m} />
          ) : (
            <p className="p-4 rounded-xl border border-zinc-800 text-zinc-500">No PO, so there's nothing to match it against.</p>
          )}
        </div>
      </div>

      <div className="px-6 py-3 border-t border-zinc-800 flex items-center justify-end gap-2 text-xs">
        <button
          type="button"
          onClick={() => {
            if (editing && !isNew) setEditing(false);
            else onClose();
          }}
          className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer"
        >
          {editing && !isNew ? "Cancel edit" : "Close"}
        </button>
        {editing && (
          <button type="button" disabled={Boolean(error) || saving} onClick={save} className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer">
            {isNew ? "Record invoice" : "Save changes"}
          </button>
        )}
      </div>
    </Modal>
  );
}
