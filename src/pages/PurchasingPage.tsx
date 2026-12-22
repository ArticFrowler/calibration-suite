import { useMemo, useState } from "react";
import { CheckCircle2, FileText, Plus, Search, ShoppingCart, TriangleAlert } from "lucide-react";
import { useDb, useFormatDate, useToday } from "../data/hooks";
import { PO_STATUS_TONE } from "../components/PurchaseOrderModal";
import { DUE_TONE, INVOICE_TONE } from "../components/InvoiceModal";
import { formatMoney, invoiceDue, matchCheck, monthSpend, poOrderedCents, poReceivedCents } from "../utils/purchasing";

export interface PurchasingFilter {
  tab?: "orders" | "invoices";
  status?: string;
  /** Invoices: only unpaid ones overdue or due soon. */
  dueOnly?: boolean;
}

interface Props {
  initial?: PurchasingFilter;
  onOpenPo: (id: string) => void;
  onOpenInvoice: (id: string) => void;
  onNewPo: () => void;
  onNewInvoice: () => void;
}

const sel = "h-9 px-2.5 rounded-lg bg-zinc-900 border text-zinc-200";

/**
 * Purchasing (Part F step 2): purchase orders and invoices, with search and dropdown filters like
 * Assets, and the totals that matter at a glance. Record keeping only.
 */
export function PurchasingPage({ initial, onOpenPo, onOpenInvoice, onNewPo, onNewInvoice }: Props) {
  const db = useDb();
  const today = useToday();
  const fd = useFormatDate();
  const sym = db.settings.currencySymbol;
  const m = (c: number) => formatMoney(c, sym);
  const [tab, setTab] = useState<"orders" | "invoices">(initial?.tab ?? "orders");
  const [q, setQ] = useState("");
  const [vendor, setVendor] = useState("");
  const [status, setStatus] = useState(initial?.status ?? "");
  const [dueOnly, setDueOnly] = useState(Boolean(initial?.dueOnly));

  const vendorName = (id: string) => db.contractors.find((c) => c.id === id)?.name ?? id;
  const soon = db.settings.invoiceDueSoonDays;
  const unpaid = db.invoices.filter((i) => i.active && i.status !== "Paid" && i.status !== "Void");
  const awaiting = unpaid.filter((i) => i.status === "Received");
  const dueList = unpaid.filter((i) => ["Overdue", "Due soon"].includes(invoiceDue(i, today, soon)));
  const openPos = db.purchaseOrders.filter((p) => p.status === "Open" || p.status === "Partly received");
  const onOrder = openPos.reduce((n, p) => n + poOrderedCents(p) - poReceivedCents(p), 0);
  const spend = monthSpend(db, today.slice(0, 7));

  const query = q.trim().toLowerCase();
  const orders = useMemo(
    () =>
      db.purchaseOrders
        .filter((p) => (status ? p.status === status : p.status !== "Cancelled"))
        .filter((p) => !vendor || p.vendorId === vendor)
        .filter(
          (p) =>
            !query ||
            [p.number, vendorName(p.vendorId), p.notes ?? "", ...p.lines.flatMap((l) => [l.description, l.assetId ?? "", ...(l.createdAssetIds ?? [])])].some((t) => t.toLowerCase().includes(query))
        )
        .sort((a, b) => b.orderDate.localeCompare(a.orderDate) || b.number.localeCompare(a.number)),
    [db, status, vendor, query] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const invoices = useMemo(
    () =>
      db.invoices
        .filter((i) => (status ? i.status === status : i.status !== "Void"))
        .filter((i) => !vendor || i.vendorId === vendor)
        .filter((i) => !dueOnly || (i.status !== "Paid" && i.status !== "Void" && ["Overdue", "Due soon"].includes(invoiceDue(i, today, soon))))
        .filter((i) => {
          const po = db.purchaseOrders.find((p) => p.id === i.purchaseOrderId);
          return !query || [i.invoiceNumber, vendorName(i.vendorId), po?.number ?? "", i.notes ?? "", i.paymentRef ?? ""].some((t) => t.toLowerCase().includes(query));
        })
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    [db, status, vendor, query, dueOnly, today, soon] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const statuses = tab === "orders" ? ["Open", "Partly received", "Received", "Closed", "Cancelled"] : ["Received", "Approved", "Disputed", "Paid", "Void"];
  const card = (label: string, value: string, hint: string, tone: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 hover:border-zinc-700 text-left space-y-1 cursor-pointer">
      <span className="block text-zinc-400">{label}</span>
      <span className={`block text-2xl font-mono font-semibold ${tone}`}>{value}</span>
      <span className="block text-zinc-500">{hint}</span>
    </button>
  );

  return (
    <div className="space-y-5 text-xs">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {card("Open purchase orders", String(openPos.length), `${m(onOrder)} still to arrive`, "text-zinc-100", () => {
          setTab("orders");
          setStatus("Open");
          setDueOnly(false);
        })}
        {card("Invoices to approve", String(awaiting.length), m(awaiting.reduce((n, i) => n + i.amountCents, 0)), awaiting.length ? "text-sky-300" : "text-zinc-100", () => {
          setTab("invoices");
          setStatus("Received");
          setDueOnly(false);
        })}
        {card(
          "Due this week or overdue",
          String(dueList.length),
          `${m(dueList.reduce((n, i) => n + i.amountCents, 0))} unpaid`,
          dueList.some((i) => invoiceDue(i, today, soon) === "Overdue") ? "text-rose-400" : dueList.length ? "text-amber-300" : "text-zinc-100",
          () => {
            setTab("invoices");
            setStatus("");
            setDueOnly(true);
          }
        )}
        {card("Invoiced this month", m(spend), new Date(today + "T12:00:00").toLocaleDateString(undefined, { month: "long", year: "numeric" }), "text-zinc-100", () => {
          setTab("invoices");
          setStatus("");
          setDueOnly(false);
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg bg-zinc-900/60 border border-zinc-800 p-0.5">
          {(
            [
              ["orders", "Purchase orders", db.purchaseOrders.filter((p) => p.status !== "Cancelled").length],
              ["invoices", "Invoices", db.invoices.filter((i) => i.status !== "Void").length],
            ] as ["orders" | "invoices", string, number][]
          ).map(([k, label, n]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setStatus("");
                setDueOnly(false);
              }}
              className={`px-3 py-1.5 rounded-md cursor-pointer ${tab === k ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}
            >
              {label} <span className="text-zinc-500 font-mono">{n}</span>
            </button>
          ))}
        </div>
        <div className="relative flex-1 min-w-56 max-w-md">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tab === "orders" ? "PO number, vendor, item, asset…" : "Invoice number, vendor, PO, reference…"}
            aria-label="Search purchasing"
            className="w-full h-9 pl-9 pr-3 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
          />
        </div>
        <select aria-label="Vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} className={`${sel} ${vendor ? "border-indigo-500/60" : "border-zinc-800"}`}>
          <option value="">Vendor: any</option>
          {db.contractors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className={`${sel} ${status ? "border-indigo-500/60" : "border-zinc-800"}`}>
          <option value="">Status: any (not {tab === "orders" ? "cancelled" : "void"})</option>
          {statuses.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        {tab === "invoices" && (
          <label className="flex items-center gap-2 text-zinc-400 cursor-pointer">
            <input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.target.checked)} className="accent-indigo-500" />
            Overdue or due within {soon} days
          </label>
        )}
        <span className="flex-1" />
        <button type="button" onClick={onNewInvoice} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
          <FileText className="w-3.5 h-3.5" /> Record invoice
        </button>
        <button type="button" onClick={onNewPo} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer">
          <Plus className="w-3.5 h-3.5" /> New purchase order
        </button>
      </div>

      <div className="rounded-xl border border-zinc-800 overflow-x-auto">
        {tab === "orders" ? (
          <table className="w-full">
            <thead className="bg-zinc-900/70 text-zinc-400 text-left">
              <tr>
                {["PO", "Vendor", "Ordered", "What", "Total", "Received", "Invoices", "Status"].map((h) => (
                  <th key={h} className={`px-4 py-2.5 font-medium ${["Total", "Received"].includes(h) ? "text-right" : ""}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {orders.map((p) => {
                const mc = matchCheck(p, db.invoices, sym);
                const assets = [...new Set(p.lines.flatMap((l) => [l.assetId, ...(l.createdAssetIds ?? [])]).filter(Boolean))];
                return (
                  <tr key={p.id} onClick={() => onOpenPo(p.id)} className={`hover:bg-zinc-800/40 cursor-pointer ${p.status === "Cancelled" ? "opacity-50" : ""}`}>
                    <td className="px-4 py-2.5 font-mono text-indigo-300 whitespace-nowrap">{p.number}</td>
                    <td className="px-4 py-2.5 text-zinc-200">{vendorName(p.vendorId)}</td>
                    <td className="px-4 py-2.5 text-zinc-300 whitespace-nowrap">{fd(p.orderDate)}</td>
                    <td className="px-4 py-2.5 text-zinc-300 max-w-md">
                      <span className="block truncate">
                        {p.lines[0]?.description}
                        {p.lines.length > 1 && <span className="text-zinc-500"> +{p.lines.length - 1} more</span>}
                      </span>
                      {assets.length > 0 && <span className="block font-mono text-zinc-500 truncate">{assets.join(", ")}</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-zinc-100">{m(poOrderedCents(p))}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-zinc-300">{m(poReceivedCents(p))}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {mc.invoiced === 0 ? (
                        <span className="text-zinc-500">None</span>
                      ) : (
                        <span className={`inline-flex items-center gap-1 ${mc.agrees ? "text-emerald-300" : "text-amber-300"}`} title={mc.agrees ? "Matches what was received" : mc.message}>
                          {mc.agrees ? <CheckCircle2 className="w-3.5 h-3.5" /> : <TriangleAlert className="w-3.5 h-3.5" />}
                          {m(mc.invoiced)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`px-2 py-0.5 rounded-md border text-[0.75rem] whitespace-nowrap ${PO_STATUS_TONE[p.status]}`}>{p.status}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="w-full">
            <thead className="bg-zinc-900/70 text-zinc-400 text-left">
              <tr>
                {["Invoice", "Vendor", "PO", "Dated", "Due", "Amount", "Status"].map((h) => (
                  <th key={h} className={`px-4 py-2.5 font-medium ${h === "Amount" ? "text-right" : ""}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {invoices.map((i) => {
                const po = db.purchaseOrders.find((p) => p.id === i.purchaseOrderId);
                const d = invoiceDue(i, today, soon);
                return (
                  <tr key={i.id} onClick={() => onOpenInvoice(i.id)} className={`hover:bg-zinc-800/40 cursor-pointer ${i.status === "Void" ? "opacity-50" : ""}`}>
                    <td className="px-4 py-2.5 font-mono text-indigo-300 whitespace-nowrap">{i.invoiceNumber}</td>
                    <td className="px-4 py-2.5 text-zinc-200">{vendorName(i.vendorId)}</td>
                    <td className="px-4 py-2.5 font-mono text-zinc-400">{po?.number ?? "—"}</td>
                    <td className="px-4 py-2.5 text-zinc-300 whitespace-nowrap">{fd(i.invoiceDate)}</td>
                    <td className={`px-4 py-2.5 whitespace-nowrap ${DUE_TONE[d]}`}>
                      {i.status === "Paid" ? `Paid ${fd(i.paidDate)}` : fd(i.dueDate)}
                      {(d === "Overdue" || d === "Due soon") && <span className="ml-1.5">· {d.toLowerCase()}</span>}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-zinc-100">{m(i.amountCents)}</td>
                    <td className="px-4 py-2.5">
                      <span className={`px-2 py-0.5 rounded-md border text-[0.75rem] ${INVOICE_TONE[i.status]}`}>{i.status}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {(tab === "orders" ? orders : invoices).length === 0 && (
          <p className="p-10 text-center text-zinc-400 flex flex-col items-center gap-2">
            <ShoppingCart className="w-5 h-5 text-zinc-600" />
            Nothing matches.
          </p>
        )}
      </div>
    </div>
  );
}
