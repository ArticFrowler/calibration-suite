/**
 * Purchasing (Part F) arithmetic and rules. Money is whole cents everywhere; these helpers turn it
 * into text and back, work out due dates from payment terms, the match check, and an asset's costs.
 */
import { Invoice, InvoiceStatus, PaymentTerms, PoLine, PoStatus, PurchaseOrder } from "../types/metrology";
import type { DbState } from "../data/store";
import { addDays } from "./planning";

/** 1234567 → "$12,345.67". Negative amounts get a minus sign. */
export function formatMoney(cents: number | undefined, symbol = "$"): string {
  if (cents === undefined || !Number.isFinite(cents)) return "—";
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  return `${neg ? "−" : ""}${symbol}${whole}.${String(abs % 100).padStart(2, "0")}`;
}

/** "1,234.5" or "$1234.50" → 123450 cents; null when it isn't an amount (more than 2 decimals too). */
export function parseMoney(text: string): number | null {
  const t = text.replace(/[$€£,\s]/g, "");
  if (!/^-?\d+(\.\d{0,2})?$/.test(t)) return null;
  const [w, f = ""] = t.replace("-", "").split(".");
  const cents = Number(w) * 100 + Number(f.padEnd(2, "0"));
  return t.startsWith("-") ? -cents : cents;
}

/** NET-30 → 30; "Due on receipt" → 0. */
export function termsDays(terms: PaymentTerms): number {
  const m = /NET-(\d+)/.exec(terms);
  return m ? Number(m[1]) : 0;
}

export function dueDateFromTerms(invoiceDate: string, terms: PaymentTerms): string {
  return addDays(invoiceDate, termsDays(terms));
}

export const lineTotal = (l: Pick<PoLine, "qty" | "unitPriceCents">) => Math.round(l.qty * l.unitPriceCents);
export const lineReceivedTotal = (l: Pick<PoLine, "receivedQty" | "unitPriceCents">) => Math.round(l.receivedQty * l.unitPriceCents);

export function poOrderedCents(po: PurchaseOrder): number {
  return po.lines.reduce((n, l) => n + lineTotal(l), 0);
}

export function poReceivedCents(po: PurchaseOrder): number {
  return po.lines.reduce((n, l) => n + lineReceivedTotal(l), 0);
}

/** Open (nothing in), Partly received, Received (everything in). Closed and Cancelled are kept. */
export function poStatusFromLines(po: Pick<PurchaseOrder, "status" | "lines">): PoStatus {
  if (po.status === "Closed" || po.status === "Cancelled") return po.status;
  const any = po.lines.some((l) => l.receivedQty > 0);
  const all = po.lines.length > 0 && po.lines.every((l) => l.receivedQty >= l.qty);
  return all ? "Received" : any ? "Partly received" : "Open";
}

export const countsTowardSpend = (i: Invoice) => i.active && i.status !== "Void";

export interface MatchCheck {
  ordered: number;
  received: number;
  /** All live invoices on the PO together (a PO can be billed in parts). */
  invoiced: number;
  /** Invoiced compared with received: 0 = agrees; positive = billed more than arrived. */
  diff: number;
  agrees: boolean;
  /** Plain words for the difference, or "" when it agrees. */
  message: string;
}

/** Three-way match (Part F step 6): PO amount, received amount, and what's been invoiced. */
export function matchCheck(po: PurchaseOrder, invoices: Invoice[], symbol = "$"): MatchCheck {
  const ordered = poOrderedCents(po);
  const received = poReceivedCents(po);
  const invoiced = invoices.filter((i) => i.purchaseOrderId === po.id && countsTowardSpend(i)).reduce((n, i) => n + i.amountCents, 0);
  const diff = invoiced - received;
  const agrees = diff === 0 && invoiced > 0;
  let message = "";
  if (invoiced === 0) message = "Not invoiced yet.";
  else if (diff > 0) message = `Billed ${formatMoney(diff, symbol)} more than has been received${invoiced > ordered ? ` (and ${formatMoney(invoiced - ordered, symbol)} over the PO)` : ""}.`;
  else if (diff < 0) message = `Billed ${formatMoney(-diff, symbol)} less than has been received${received < ordered ? "" : "; more invoices may follow"}.`;
  return { ordered, received, invoiced, diff, agrees, message };
}

export type InvoiceDue = "Paid" | "Void" | "Overdue" | "Due soon" | "Not due";

export function invoiceDue(i: Pick<Invoice, "status" | "dueDate">, today: string, soonDays: number): InvoiceDue {
  if (i.status === "Paid") return "Paid";
  if (i.status === "Void") return "Void";
  if (i.dueDate < today) return "Overdue";
  if (i.dueDate <= addDays(today, soonDays)) return "Due soon";
  return "Not due";
}

/** Which status changes are allowed from each status (Part F step 7). */
export const INVOICE_NEXT: Record<InvoiceStatus, InvoiceStatus[]> = {
  Received: ["Approved", "Disputed", "Void"],
  Approved: ["Paid", "Disputed", "Void"],
  Disputed: ["Received", "Void"],
  Paid: [],
  Void: [],
};

export interface CostRow {
  date: string;
  kind: string;
  description: string;
  vendorName: string;
  /** Where it came from: a PO number, or a send-out number for costs entered at check-in. */
  source: string;
  poId?: string;
  amountCents: number;
  /** Received (money spent) or still on order. */
  received: boolean;
  invoiceStatus?: string;
}

/**
 * Everything spent on one asset (Part F step 8): PO lines for it (cals, repairs, other), the line it
 * was bought on, and costs typed at contractor check-in before Purchasing existed.
 */
export function assetCosts(db: DbState, assetId: string): { rows: CostRow[]; spent: number; onOrder: number } {
  const rows: CostRow[] = [];
  const vendor = (id: string) => db.contractors.find((c) => c.id === id)?.name ?? id;
  const coveredSendOuts = new Set<string>();
  for (const po of db.purchaseOrders) {
    if (po.status === "Cancelled") continue;
    const inv = db.invoices.filter((i) => i.purchaseOrderId === po.id && countsTowardSpend(i));
    const invText = inv.length ? inv.map((i) => i.status).join(", ") : "Not invoiced";
    for (const l of po.lines) {
      const bought = Boolean(l.createdAssetIds?.includes(assetId));
      if (l.assetId !== assetId && !bought) continue;
      if (l.sendOutId) coveredSendOuts.add(`${l.sendOutId}:${l.assetId}`);
      const got = l.receivedQty > 0;
      // A purchase line for several units counts one unit's price against the asset made from it.
      const amount = bought && l.qty > 1 ? l.unitPriceCents : got ? lineReceivedTotal(l) : lineTotal(l);
      rows.push({
        date: l.receivedAt ?? po.orderDate,
        kind: bought ? "Purchase" : l.kind,
        description: l.description,
        vendorName: vendor(po.vendorId),
        source: po.number,
        poId: po.id,
        amountCents: amount,
        received: got,
        invoiceStatus: invText,
      });
    }
  }
  for (const so of db.sendOuts) {
    for (const l of so.lines) {
      if (l.assetId !== assetId || l.actualCostCents === undefined || coveredSendOuts.has(`${so.id}:${assetId}`)) continue;
      rows.push({
        date: l.receivedAt ?? so.sentDate,
        kind: "Calibration",
        description: `Outside calibration (cost entered at check-in)`,
        vendorName: vendor(so.contractorId),
        source: so.number,
        amountCents: l.actualCostCents,
        received: Boolean(l.receivedAt),
      });
    }
  }
  // Repairs and other work logged on the asset, with a cost.
  for (const e of db.assetEvents) {
    if (e.assetId !== assetId || !e.active || !e.costCents) continue;
    rows.push({ date: e.date, kind: e.kind, description: e.description, vendorName: "—", source: "Use log", amountCents: e.costCents, received: true });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  return {
    rows,
    spent: rows.filter((r) => r.received).reduce((n, r) => n + r.amountCents, 0),
    onOrder: rows.filter((r) => !r.received).reduce((n, r) => n + r.amountCents, 0),
  };
}

/** Invoice totals for one calendar month (YYYY-MM), live invoices only, by invoice date. */
export function monthSpend(db: DbState, month: string): number {
  return db.invoices.filter((i) => countsTowardSpend(i) && i.invoiceDate.startsWith(month)).reduce((n, i) => n + i.amountCents, 0);
}
