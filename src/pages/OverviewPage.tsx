import {
  AlertTriangle,
  CalendarX,
  CheckCircle2,
  CalendarCheck,
  CalendarClock,
  Clock,
  Flag,
  Gauge,
  Play,
  Sigma,
  Truck,
  FileCheck2,
  Receipt,
  CircleDollarSign,
  HandHelping,
  Mail,
} from "lucide-react";
import { useState } from "react";
import { visibleBoxes } from "../utils/overviewBoxes";
import { can } from "../data/permissions";
import { DueNoticesModal } from "../components/DueNoticesModal";
import { formatMoney, invoiceDue, monthSpend } from "../utils/purchasing";
import type { PurchasingFilter } from "./PurchasingPage";
import { AssetView, CalStatus } from "../types/metrology";
import { StatusBadge } from "../components/StatusBadge";
import { useAssetViews, useDb, useToday, useFormatDate } from "../data/hooks";
import { tablesNeedingAttention } from "../data/views";
import { daysBetween } from "../utils/dates";
import { openReviewCount } from "../data/reviews";
import { needsPlanning, plannedAssets, woDays } from "../utils/planning";

/** Filters the Overview cards open the Assets tab with. */
export interface AssetsPreset {
  statuses?: CalStatus[];
  dueWindow?: string;
  custody?: string[];
}

interface Props {
  onOpenAsset: (assetId: string) => void;
  onStartCalibration: (assetId: string) => void;
  onSendOut: (assetId: string, contractorId?: string) => void;
  onShowAssets: (preset: AssetsPreset) => void;
  onOpenCertificate: (certNumber: string) => void;
  /** Opens Uncertainty Tables filtered to the ones needing attention (D11 step 8). */
  onShowTables: () => void;
  onShowReview: () => void;
  onShowCalendar: () => void;
  onOpenWorkOrder: (id: string) => void;
  /** Opens Purchasing with a starting filter (Part F step 10). */
  onShowPurchasing: (f: PurchasingFilter) => void;
}

const DUE_LIST_LIMIT = 12;

/**
 * Overview (D1): counts from the shared status rule, each opening the Assets tab already filtered;
 * the due list (overdue first, then by due date); recent calibrations.
 */
export function OverviewPage({ onOpenAsset, onStartCalibration, onSendOut, onShowAssets, onOpenCertificate, onShowTables, onShowReview, onShowCalendar, onOpenWorkOrder, onShowPurchasing }: Props) {
  const db = useDb();
  const [notices, setNotices] = useState(false);
  const fd = useFormatDate();
  const today = useToday();
  const all = useAssetViews();
  const active = all.filter((a) => a.lifecycle === "Active");
  const needsCal = active.filter((a) => a.calRequirement !== "No calibration required");
  const count = (s: CalStatus) => active.filter((a) => a.status === s).length;

  const overdue = count("Overdue");
  const dueSoon = count("Due Soon");
  const oot = count("Out of Tolerance");
  const review = openReviewCount(db);
  const planned = plannedAssets(db);
  // Due within the window (or overdue) with no work order or send-out yet (H4 step 8).
  const unplanned = active.filter(
    (a) => needsPlanning(a) && (a.status === "Overdue" || a.status === "Due Soon") && !planned.has(a.id)
  ).length;
  const nextWo = db.workOrders
    .filter((w) => w.active && !w.contractorId && (w.status === "Planned" || w.status === "In progress") && (w.endDate ?? w.plannedDate) >= today)
    .sort((a, b) => a.plannedDate.localeCompare(b.plannedDate))[0];
  const atContractor = active.filter((a) => a.custody === "At contractor").length;
  const openLoans = db.checkOuts.filter((c) => !c.returnedAt);
  const checkedOut = openLoans.length;
  const overdueLoans = openLoans.filter((c) => c.expectedReturn && c.expectedReturn < today).length;
  const boxes = visibleBoxes(db);
  const shown = new Set(boxes.map((b) => b.id));
  const order = new Map(boxes.map((b, i) => [b.id, i]));
  const good = needsCal.filter((a) => a.status === "In Tolerance" || a.status === "Due Soon").length;
  const compliance = needsCal.length ? (good / needsCal.length) * 100 : 100;
  const tablesAttention = tablesNeedingAttention(db, today).length;
  // Purchasing (Part F step 10).
  const toApprove = db.invoices.filter((i) => i.status === "Received").length;
  const dueInvoices = db.invoices.map((i) => invoiceDue(i, today, db.settings.invoiceDueSoonDays)).filter((d) => d === "Overdue" || d === "Due soon");
  const overdueInvoices = dueInvoices.filter((d) => d === "Overdue").length;
  const spend = monthSpend(db, today.slice(0, 7));

  const days = (a: AssetView) => (a.dueDate ? daysBetween(today, a.dueDate) ?? -9999 : -9999);
  const dueList = active
    .filter((a) => ["Overdue", "Due Soon", "Out of Tolerance", "Needs Review", "Calibrate Before Use"].includes(a.status))
    .sort((a, b) => {
      // Overdue first, then failed / review, then by due date.
      const rank = (x: AssetView) => (x.status === "Overdue" ? 0 : x.status === "Out of Tolerance" || x.status === "Needs Review" ? 1 : 2);
      return rank(a) - rank(b) || days(a) - days(b);
    });

  const recent = [...db.records]
    .filter((r) => r.active)
    .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt))
    .slice(0, 5);

  const cards: {
    id: string;
    label: string;
    value: string | number;
    hint: string;
    icon: React.ReactNode;
    tone: string;
    preset: AssetsPreset;
    onClick?: () => void;
  }[] = [
    { id: "active", label: "Active assets", value: active.length, hint: `${all.length - active.length} inactive`, icon: <Gauge className="w-4 h-4 text-indigo-400" />, tone: "text-zinc-100", preset: {} },
    { id: "overdue", label: "Overdue", value: overdue, hint: "Past their due date", icon: <CalendarX className="w-4 h-4 text-orange-400" />, tone: overdue ? "text-orange-400" : "text-zinc-100", preset: { statuses: ["Overdue"] } },
    { id: "dueSoon", label: `Due within ${db.settings.dueSoonDays} days`, value: dueSoon, hint: "Coming due", icon: <Clock className="w-4 h-4 text-amber-400" />, tone: dueSoon ? "text-amber-400" : "text-zinc-100", preset: { statuses: ["Due Soon"] } },
    { id: "oot", label: "Out of tolerance", value: oot, hint: "Failed their last calibration", icon: <AlertTriangle className="w-4 h-4 text-rose-400" />, tone: oot ? "text-rose-400" : "text-zinc-100", preset: { statuses: ["Out of Tolerance"] } },
    {
      id: "unplanned", label: "Due, nothing planned",
      value: unplanned,
      hint: "Due soon or overdue, no work order",
      icon: <CalendarClock className="w-4 h-4 text-amber-400" />,
      tone: unplanned ? "text-amber-400" : "text-zinc-100",
      preset: {},
      onClick: onShowCalendar,
    },
    {
      id: "review", label: "Needs review",
      value: review,
      hint: "Flagged, failed, or used a failed standard",
      icon: <Flag className="w-4 h-4 text-fuchsia-300" />,
      tone: review ? "text-fuchsia-300" : "text-zinc-100",
      preset: {},
      onClick: onShowReview,
    },
    {
      id: "checkedOut",
      label: "Checked out",
      value: checkedOut,
      hint: overdueLoans ? `${overdueLoans} past their return date` : "Lent to people",
      icon: <HandHelping className="w-4 h-4 text-sky-300" />,
      tone: overdueLoans ? "text-orange-400" : "text-zinc-100",
      preset: { custody: ["Checked out"] },
    },
    { id: "atContractor", label: "At contractors", value: atContractor, hint: "Out for calibration", icon: <Truck className="w-4 h-4 text-sky-300" />, tone: "text-zinc-100", preset: { custody: ["At contractor"] } },
    {
      id: "compliance", label: "In compliance",
      value: `${compliance.toFixed(1)}%`,
      hint: `${good} of ${needsCal.length} in date and in tolerance`,
      icon: <CheckCircle2 className="w-4 h-4 text-emerald-400" />,
      tone: compliance >= 95 ? "text-emerald-400" : compliance >= 85 ? "text-amber-400" : "text-rose-400",
      preset: { statuses: ["In Tolerance", "Due Soon"] },
    },
    {
      id: "nextPlanned", label: "Next planned day",
      value: nextWo ? new Date((woDays(nextWo).find((d) => d >= today) ?? nextWo.plannedDate) + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—",
      hint: nextWo ? `${nextWo.number} · ${nextWo.lines.length} item${nextWo.lines.length === 1 ? "" : "s"}` : "Nothing planned yet",
      icon: <CalendarCheck className="w-4 h-4 text-sky-300" />,
      tone: "text-zinc-100",
      preset: {},
      onClick: nextWo ? () => onOpenWorkOrder(nextWo.id) : onShowCalendar,
    },
    {
      id: "invoicesApprove", label: "Invoices to approve",
      value: toApprove,
      hint: "Received, not yet approved",
      icon: <FileCheck2 className="w-4 h-4 text-indigo-300" />,
      tone: toApprove ? "text-indigo-300" : "text-zinc-100",
      preset: {},
      onClick: () => onShowPurchasing({ tab: "invoices", status: "Received" }),
    },
    {
      id: "invoicesDue", label: "Invoices due",
      value: dueInvoices.length,
      hint: overdueInvoices ? `${overdueInvoices} overdue` : `Within ${db.settings.invoiceDueSoonDays} days`,
      icon: <Receipt className="w-4 h-4 text-amber-400" />,
      tone: overdueInvoices ? "text-orange-400" : dueInvoices.length ? "text-amber-400" : "text-zinc-100",
      preset: {},
      onClick: () => onShowPurchasing({ tab: "invoices", dueOnly: true }),
    },
    {
      id: "spend", label: "Spend this month",
      value: formatMoney(spend, db.settings.currencySymbol),
      hint: "Invoiced, not void",
      icon: <CircleDollarSign className="w-4 h-4 text-emerald-400" />,
      tone: "text-zinc-100",
      preset: {},
      onClick: () => onShowPurchasing({ tab: "invoices" }),
    },
    ...(db.settings.uncertaintyOn
      ? [
          {
            id: "tables", label: "Uncertainty tables",
            value: tablesAttention,
            hint: tablesAttention ? "Need attention" : "All up to date",
            icon: <Sigma className="w-4 h-4 text-indigo-400" />,
            tone: tablesAttention ? "text-amber-400" : "text-zinc-100",
            preset: {},
            onClick: onShowTables,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-6 text-xs">
      {can(db, "notices") && (
        <div className="flex justify-end">
          <button type="button" onClick={() => setNotices(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
            <Mail className="w-3.5 h-3.5" /> Email due notices
          </button>
        </div>
      )}
      {notices && <DueNoticesModal onClose={() => setNotices(false)} />}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6 gap-3">
        {cards
          .filter((c) => shown.has(c.id))
          .sort((a, b) => order.get(a.id)! - order.get(b.id)!)
          .map((c) => (
            <button
              key={c.label}
              type="button"
              onClick={() => (c.onClick ? c.onClick() : onShowAssets(c.preset))}
              title={c.onClick ? undefined : "Open the asset list with this filter"}
              className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 hover:border-zinc-700 hover:bg-zinc-900 text-left space-y-1.5 cursor-pointer"
            >
              <span className="flex items-center justify-between text-zinc-400">
                {c.label}
                {c.icon}
              </span>
              <span className={`block text-3xl font-mono font-semibold ${c.tone}`}>{c.value}</span>
              <span className="block text-[0.75rem] text-zinc-500">{c.hint}</span>
            </button>
          ))}
      </div>

      {(shown.has("needsAttention") || shown.has("recent")) && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          {/* Due list */}
          {shown.has("needsAttention") && (
            <section className={`${shown.has("recent") ? "xl:col-span-2" : "xl:col-span-3"} rounded-xl bg-zinc-900/50 border border-zinc-800/80 overflow-hidden`}>
              <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between">
                <span className="font-semibold text-zinc-200">Needs attention ({dueList.length})</span>
                {dueList.length > DUE_LIST_LIMIT && (
                  <button
                    type="button"
                    onClick={() => onShowAssets({ statuses: ["Overdue", "Due Soon", "Out of Tolerance", "Needs Review", "Calibrate Before Use"] })}
                    className="text-indigo-400 hover:text-indigo-300 cursor-pointer"
                  >
                    View all
                  </button>
              )}
            </div>
            {dueList.length === 0 ? (
              <div className="p-8 text-center text-zinc-400">
                <CheckCircle2 className="w-5 h-5 mx-auto text-emerald-400 mb-2" />
                Nothing overdue, failed or due in the next {db.settings.dueSoonDays} days.
              </div>
            ) : (
              <div className="divide-y divide-zinc-800/70">
                {dueList.slice(0, DUE_LIST_LIMIT).map((a) => {
                  const d = a.dueDate ? daysBetween(today, a.dueDate) : null;
                  return (
                    <div key={a.id} className="px-4 py-2.5 flex items-center gap-3 hover:bg-zinc-800/30">
                      <button type="button" onClick={() => onOpenAsset(a.id)} className="flex-1 min-w-0 text-left cursor-pointer">
                        <span className="font-mono text-indigo-400">{a.id}</span>{" "}
                        <span className="text-zinc-100">{a.name}</span>
                        <span className="block text-zinc-500 truncate">
                          {a.dueDate ? `Due ${fd(a.dueDate)}` : "No due date"}
                          {d !== null && (d < 0 ? ` · ${-d} days overdue` : d === 0 ? " · today" : ` · in ${d} days`)}
                          {a.toolOwner && ` · ${a.toolOwner}`}
                          {a.calibrationProvider === "External" && ` · outside cal${a.contractorName ? ` (${a.contractorName})` : ""}`}
                          {planned.get(a.id) && ` · planned ${fd(planned.get(a.id)!.date)}`}
                        </span>
                      </button>
                      <StatusBadge status={a.status} />
                      {a.custody === "At contractor" ? (
                        <span className="px-2.5 py-1.5 text-zinc-400">At contractor</span>
                      ) : a.calibrationProvider === "External" ? (
                        <button
                          type="button"
                          onClick={() => onSendOut(a.id, a.assignedContractorId)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                        >
                          <Truck className="w-3.5 h-3.5" /> Send out
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onStartCalibration(a.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5" /> Calibrate
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
          )}

          {/* Recent calibrations */}
          {shown.has("recent") && (
            <section className={`${shown.has("needsAttention") ? "" : "xl:col-span-3"} rounded-xl bg-zinc-900/50 border border-zinc-800/80 overflow-hidden h-fit`}>
              <div className="px-4 py-3 border-b border-zinc-800/80 font-semibold text-zinc-200">Recent calibrations</div>
              {recent.length === 0 ? (
                <div className="p-6 text-center text-zinc-500">No calibrations yet.</div>
              ) : (
                <div className="divide-y divide-zinc-800/70">
                  {recent.map((r) => (
                    <button
                      key={r.recordId}
                      type="button"
                      onClick={() => onOpenCertificate(r.certNumber)}
                      className="w-full px-4 py-2.5 text-left hover:bg-zinc-800/30 cursor-pointer"
                    >
                      <span className="flex items-center justify-between">
                        <span>
                          <span className="font-mono text-indigo-400">{r.assetId}</span>{" "}
                          <span className="text-zinc-200">{r.assetName}</span>
                        </span>
                        <span
                          className={`font-mono ${
                            r.overallStatus === "Fail" ? "text-rose-400" : r.overallStatus === "Adjusted & Pass" ? "text-amber-300" : "text-emerald-400"
                          }`}
                        >
                          {r.overallStatus}
                        </span>
                      </span>
                      <span className="block text-zinc-500">
                        {fd(r.date)} · {r.technician} · {r.certNumber}
                      </span>
                    </button>
                  ))}
                </div>
            )}
          </section>
          )}
        </div>
      )}
    </div>
  );
}
