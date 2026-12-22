import { useBusy } from "../hooks/useBusy";
import { CheckInModal, CheckOutModal, UseLogIcon, UseLogPanel } from "../components/LoansAndEvents";
import { can } from "../data/permissions";
import { lineDate } from "../utils/planning";
import { useMemo, useState } from "react";
import { stdsOfPoint } from "../utils/standards";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  AlertTriangle,
  ArrowLeft,
  Ban,
  BookOpen,
  Building2,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  History,
  Link2,
  MessageSquare,
  PackageCheck,
  Pencil,
  Play,
  RotateCcw,
  Unlock,
  CalendarPlus,
  Sigma,
  Trash2,
  Truck,
  XCircle,
  CircleDollarSign,
  Award,
  Replace,
  Tag,
} from "lucide-react";
import { LabelPrintModal } from "../components/LabelPrintModal";
import { assetCosts, formatMoney } from "../utils/purchasing";
import { AssetView, AttachmentKind, AuditRevision, CalibrationRecord, Note, SendOut } from "../types/metrology";
import { StatusBadge } from "../components/StatusBadge";
import { CertificateView } from "../components/CertificateView";
import { MoveAssetsModal, ReasonModal } from "../components/AssignAssetsModals";
import { AttachmentLink, FilePicker, PendingFileRow } from "../components/ui/FilePicker";
import { Toggle } from "../components/ui/Field";
import * as api from "../data/api";
import { useAssetViews, useDb, useToday, useFormatDate } from "../data/hooks";
import { auditAboutAsset } from "../data/audit";
import { effectiveDueDateStyle, locationLabel, standardHas17025, templateMatchScore, uncertaintyTableStatus, userName } from "../data/views";
import { sealedLimit } from "../utils/status";
import { addMonths, daysBetween } from "../utils/dates";
import { Modal } from "../components/ui/Modal";
import { plainNumber } from "../utils/metrologyMath";
import { withToast } from "../utils/notify";

/**
 * Asset detail view (D7): everything about one asset on one page, its whole history with each
 * certificate opening inside it, its files and notes, and links to everything it touches (H1, H2, I2).
 */

interface Props {
  assetId: string;
  /** When set, that record's certificate is open (D7 step 5). */
  openRecordId?: string;
  onBack: () => void;
  onOpenRecord: (recordId: string | undefined) => void;
  onStartCalibration: (assetId: string) => void;
  onEdit: (assetId: string) => void;
  onDeactivate: (assetId: string) => void;
  onReactivate: (assetId: string) => void;
  onSendOut: (assetId: string, contractorId?: string) => void;
  onReceive: (sendOut: SendOut, assetId: string) => void;
  onOpenContractor: (contractorId: string) => void;
  onOpenSheet: (templateId: string) => void;
  onMakeSheet: (asset: AssetView) => void;
  onOpenAsset: (assetId: string) => void;
  onOpenUncertainty: () => void;
  onOpenWorkOrder: (workOrderId: string) => void;
  /** Opens the Audit page on this asset's full history. */
  onShowAudit: (assetId: string, name: string) => void;
  onOpenPo: (poId: string) => void;
  /** Replace (Part F step 9): retire this one and start a PO for the new one. */
  onReplace: (assetId: string) => void;
}

type Tab = "history" | "reports" | "uselog" | "files" | "notes" | "costs" | "linked";

export function AssetDetailPage(props: Props) {
  const { assetId, openRecordId, onBack, onOpenRecord } = props;
  const db = useDb();
  const canEdit = can(db, "assets.edit");
  const canCal = can(db, "calibrate");
  const canSend = can(db, "sendouts");
  const canLoan = can(db, "loans");
  const [loanAction, setLoanAction] = useState<"out" | "in" | null>(null);
  const fd = useFormatDate();
  const assets = useAssetViews();
  const today = useToday();
  const asset = assets.find((a) => a.id === assetId);
  const [tab, setTab] = useState<Tab>("history");
  const [moving, setMoving] = useState(false);
  const [reviewing, setReviewing] = useState<CalibrationRecord | null>(null);
  const [dateAction, setDateAction] = useState<"extend" | "unseal" | null>(null);
  const [labelOpen, setLabelOpen] = useState(false);
  const costs = assetCosts(db, assetId);
  const replacementPo = db.purchaseOrders.find((p) => p.status !== "Cancelled" && p.lines.some((l) => l.replacesAssetId === assetId && !(l.createdAssetIds ?? []).length));
  const plannedWo = db.workOrders.find(
    (w) => w.active && !w.contractorId && (w.status === "Planned" || w.status === "In progress") && w.lines.some((l) => l.assetId === assetId && !l.recordId && !l.skippedReason)
  );

  // Every record, corrected and voided ones too (they're kept and shown in the history).
  const allRecords = useMemo(
    () => db.records.filter((r) => r.assetId === assetId).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)),
    [db.records, assetId]
  );
  const records = useMemo(() => allRecords.filter((r) => r.active), [allRecords]);
  const [recordAction, setRecordAction] = useState<{ kind: "reopen" | "void"; r: CalibrationRecord } | null>(null);
  const draft = db.drafts.find((d) => d.active && d.assetId === assetId);
  const openSendOut = db.sendOuts.find((s) => s.lines.some((l) => l.assetId === assetId && !l.receivedAt && !l.cancelledReason));

  if (!asset) {
    return (
      <div className="p-8 rounded-xl border border-zinc-800 text-center text-xs text-zinc-400 space-y-3">
        <p>Asset {assetId} wasn't found.</p>
        <button type="button" onClick={onBack} className="px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-100 cursor-pointer">
          Back
        </button>
      </div>
    );
  }

  const inactive = asset.lifecycle !== "Active";
  const atContractor = asset.custody === "At contractor";
  const loan = api.openLoan(db, asset.id);
  const loanee = db.people.find((p) => p.id === loan?.personId);
  const loanLate = !!loan?.expectedReturn && loan.expectedReturn < today;
  const owner = db.people.find((p) => p.id === asset.ownerPersonId);
  const assigned = db.contractors.find((c) => c.id === asset.assignedContractorId);
  const holder = db.contractors.find((c) => c.id === asset.custodyContractorId);
  const sheets = db.templates
    .filter((t) => t.active)
    .map((t) => ({ t, score: templateMatchScore(asset, t) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  const record = openRecordId ? allRecords.find((r) => r.recordId === openRecordId) : undefined;

  const Info = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <>
      <dt className="text-zinc-500">{label}</dt>
      <dd className="text-zinc-100 min-w-0 break-words">{children}</dd>
    </>
  );

  return (
    <div className="space-y-5 text-xs">
      {/* Header and actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <button type="button" onClick={onBack} className="mt-0.5 p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label="Back" title="Back">
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <span className="font-mono text-indigo-400">{asset.id}</span>
            <h2 className="text-lg font-semibold text-zinc-100 leading-tight">{asset.name}</h2>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <StatusBadge status={asset.status} />
              {asset.isStandard && <span className="px-2 py-0.5 rounded-full border border-indigo-500/40 text-indigo-300">Reference standard</span>}
              {atContractor && <span className="px-2 py-0.5 rounded-full border border-amber-500/40 text-amber-300">At {holder?.name ?? "contractor"}</span>}
              {api.isExtended(asset) && (
                <span className="px-2 py-0.5 rounded-full border border-amber-500/50 text-amber-300" title={asset.extensions?.[asset.extensions.length - 1]?.reason}>
                  Extended to {fd(asset.dueDate)}
                </span>
              )}
              {(loan || asset.custody === "Checked out") && (
                <span className={`px-2 py-0.5 rounded-full border ${loanLate ? "border-rose-500/50 text-rose-300" : "border-sky-500/40 text-sky-300"}`}>
                  Checked out{loanee ? ` to ${loanee.name}` : ""}
                  {loan?.expectedReturn ? ` · ${loanLate ? "was due back" : "back by"} ${fd(loan.expectedReturn)}` : ""}
                </span>
              )}
              {draft && <span className="px-2 py-0.5 rounded-full border border-emerald-500/40 text-emerald-300">Calibration in progress</span>}
              {plannedWo && (
                <button
                  type="button"
                  onClick={() => props.onOpenWorkOrder(plannedWo.id)}
                  className="px-2 py-0.5 rounded-full border border-sky-500/40 text-sky-300 hover:bg-sky-500/10 cursor-pointer"
                >
                  Planned {fd(lineDate(plannedWo, plannedWo.lines.find((l) => l.assetId === assetId)!))} · {plannedWo.number}
                </button>
              )}
              {inactive && <span className="px-2 py-0.5 rounded-full border border-zinc-600 text-zinc-400">{asset.lifecycle}</span>}
              {asset.replacedByAssetId && (
                <button type="button" onClick={() => props.onOpenAsset(asset.replacedByAssetId!)} className="px-2 py-0.5 rounded-full border border-sky-500/40 text-sky-300 hover:bg-sky-500/10 cursor-pointer">
                  Replaced by {asset.replacedByAssetId}
                </button>
              )}
              {asset.replacesAssetId && (
                <button type="button" onClick={() => props.onOpenAsset(asset.replacesAssetId!)} className="px-2 py-0.5 rounded-full border border-zinc-600 text-zinc-300 hover:bg-zinc-800 cursor-pointer">
                  Replaces {asset.replacesAssetId}
                </button>
              )}
              {replacementPo && (
                <button type="button" onClick={() => props.onOpenPo(replacementPo.id)} className="px-2 py-0.5 rounded-full border border-amber-500/40 text-amber-300 hover:bg-amber-500/10 cursor-pointer">
                  Replacement on order · {replacementPo.number}
                </button>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canLoan && (loan || asset.custody === "Checked out") ? (
            <button type="button" onClick={() => setLoanAction("in")} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white cursor-pointer">
              <ArrowDownToLine className="w-3.5 h-3.5" /> Check in
            </button>
          ) : (
            canLoan &&
            !inactive &&
            !atContractor && (
              <button type="button" onClick={() => setLoanAction("out")} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">
                <ArrowUpFromLine className="w-3.5 h-3.5 text-sky-400" /> Check out
              </button>
            )
          )}
          {!canSend ? null : atContractor && openSendOut ? (
            <button type="button" onClick={() => props.onReceive(openSendOut, asset.id)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
              <PackageCheck className="w-3.5 h-3.5" /> Receive back
            </button>
          ) : (
            asset.calibrationProvider === "External" &&
            !inactive && (
              <button type="button" onClick={() => props.onSendOut(asset.id, asset.assignedContractorId)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">
                <Truck className="w-3.5 h-3.5 text-indigo-400" /> Send out
              </button>
            )
          )}
          {canCal && <button
            type="button"
            disabled={inactive || atContractor}
            title={atContractor ? "It's at the contractor; receive it back first" : inactive ? "Make it active first" : undefined}
            onClick={() => props.onStartCalibration(asset.id)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed text-white cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" /> {draft ? "Resume calibration" : "Start calibration"}
          </button>}
          {canEdit && <button type="button" onClick={() => props.onEdit(asset.id)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">
            <Pencil className="w-3.5 h-3.5" /> Edit
          </button>}
          {canEdit && can(db, "purchasing") && !inactive && !atContractor && (
            <button type="button" onClick={() => props.onReplace(asset.id)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer" title="Retire it and order a replacement">
              <Replace className="w-3.5 h-3.5" /> Replace
            </button>
          )}
          {(canEdit || canCal) && asset.sealedSince && !inactive && (
            <button type="button" onClick={() => setDateAction("unseal")} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 cursor-pointer" title="Break the seal and put it in use: its calibration period starts now">
              <Unlock className="w-3.5 h-3.5" /> Open seal
            </button>
          )}
          {can(db, "extend") && !api.isExtended(asset) && !inactive && !asset.sealedSince && asset.calRequirement !== "No calibration required" && (
            <button type="button" onClick={() => setDateAction("extend")} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer" title="Push the due date out, with a reason">
              <CalendarPlus className="w-3.5 h-3.5" /> Extend
            </button>
          )}
          {(canEdit || canCal) && !inactive && (
            <button type="button" onClick={() => setLabelOpen(true)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer" title="Print its calibration label">
              <Tag className="w-3.5 h-3.5" /> Label
            </button>
          )}
          {!canEdit ? null : inactive ? (
            <button type="button" onClick={() => props.onReactivate(asset.id)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-emerald-300 cursor-pointer">
              <RotateCcw className="w-3.5 h-3.5" /> Make active
            </button>
          ) : (
            <button type="button" onClick={() => props.onDeactivate(asset.id)} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-rose-300 hover:bg-rose-500/10 cursor-pointer">
              <Ban className="w-3.5 h-3.5" /> Mark inactive
            </button>
          )}
        </div>
      </div>

      {/* Everything about the asset (D7 step 3) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80">
          <h3 className="font-semibold text-zinc-300 mb-2">Item</h3>
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-y-1.5">
            <Info label="Make / model">
              {asset.manufacturer} <span className="font-mono">{asset.model}</span>
            </Info>
            <Info label="Serial">
              <span className="font-mono">{asset.serial || "—"}</span>
            </Info>
            <Info label="Discipline">
              {asset.typeName} → {asset.subtypeName}
            </Info>
            <Info label="Resolution">{asset.resolution ? `${plainNumber(asset.resolution.value)} ${asset.resolution.unit}` : "—"}</Info>
            {asset.rfidTag && (
              <Info label="RFID / barcode">
                <span className="font-mono">{asset.rfidTag}</span>
              </Info>
            )}
            {asset.legacyId && (
              <Info label="Old ID">
                <span className="font-mono">{asset.legacyId}</span>
              </Info>
            )}
          </dl>
        </section>
        <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80">
          <h3 className="font-semibold text-zinc-300 mb-2">Where and whose</h3>
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-y-1.5">
            <Info label="Department">{asset.department || "—"}</Info>
            <Info label="Owner">
              {asset.toolOwner || "—"}
              {owner?.email && <span className="block text-zinc-500">{owner.email}</span>}
            </Info>
            <Info label="Location">{asset.location || "—"}</Info>
            {asset.lifecycle === "In Storage" && (
              <Info label="Stored at">
                <span className="text-amber-200">{locationLabel(db.locations, asset.storageLocationId) || "—"}</span>
              </Info>
            )}
            <Info label="Custody">
              {atContractor ? (
                <button type="button" onClick={() => holder && props.onOpenContractor(holder.id)} className="text-amber-300 hover:underline cursor-pointer text-left">
                  At {holder?.name ?? "contractor"}
                  {openSendOut && ` · ${openSendOut.number}, sent ${openSendOut.sentDate}`}
                </button>
              ) : (
                "In house"
              )}
            </Info>
          </dl>
        </section>
        <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80">
          <h3 className="font-semibold text-zinc-300 mb-2">Calibration</h3>
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-y-1.5">
            <Info label="Requirement">{asset.calRequirement}</Info>
            <Info label="Interval">
              {asset.intervalMonths} months · {effectiveDueDateStyle(db, asset).toLowerCase()}
            </Info>
            <Info label="Last / due">
              {asset.sealedSince ? (
                <span>
                  <span className="font-mono">{asset.lastCal ? fd(asset.lastCal) : "—"}</span> · <span className="text-indigo-300">sealed, dates pending</span>
                  <span className="block text-zinc-500">
                    Sealed {daysBetween(asset.sealedSince, today) ?? 0} days; limit {fd(sealedLimit(asset.sealedSince, db.settings.sealedMaxAmount, db.settings.sealedMaxUnit))}. The period starts when it's opened.
                  </span>
                </span>
              ) : (
                <span className="font-mono">
                  {asset.lastCal ? fd(asset.lastCal) : "—"} → {asset.dueDate ? fd(asset.dueDate) : "—"}
                  {asset.unsealedOn && <span className="block font-sans text-zinc-500">Period started {fd(asset.unsealedOn)}, when it was opened</span>}
                </span>
              )}
            </Info>
            {(asset.extensions ?? []).length > 0 && (
              <Info label="Extended">
                {asset.extensions!.map((x, i) => (
                  <span key={i} className="block text-amber-200">
                    {fd(x.from)} → {fd(x.to)} <span className="text-zinc-400">: {x.reason}</span>
                  </span>
                ))}
              </Info>
            )}
            <Info label="Provider">
              <span className="flex items-center gap-2">
                {assigned ? (
                  <button type="button" onClick={() => props.onOpenContractor(assigned.id)} className="text-indigo-300 hover:underline cursor-pointer">
                    {assigned.name}
                  </button>
                ) : (
                  "In house"
                )}
                {!inactive && (
                  <button type="button" onClick={() => setMoving(true)} className="text-zinc-500 hover:text-zinc-200 underline cursor-pointer">
                    change
                  </button>
                )}
              </span>
            </Info>
            {asset.accreditationsRequired.length > 0 && (
              <Info label="Needs">{asset.accreditationsRequired.map((id) => db.accreditations.find((a) => a.id === id)?.name ?? id).join(", ")}</Info>
            )}
            {asset.estimatedCostCents !== undefined && (
              <Info label="Outside cal price">
                <span className="font-mono">{formatMoney(asset.estimatedCostCents, db.settings.currencySymbol)}</span>{" "}
                <span className="text-zinc-500">{asset.calibrationProvider === "External" ? "expected" : "saved each time it's done in house"}</span>
              </Info>
            )}
          </dl>
        </section>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 bg-zinc-900/70 p-1 rounded-lg border border-zinc-800/80 w-fit">
        {(
          [
            ["history", "History", History, records.length],
            ["reports", "Calibration reports", Award, records.length],
            ["uselog", "Use log", UseLogIcon, db.checkOuts.filter((c) => c.assetId === asset.id).length + db.assetEvents.filter((e) => e.assetId === asset.id && e.active).length],
            ["files", "Files", FileText, undefined],
            ["notes", "Notes", MessageSquare, db.notes.filter((n) => n.active && n.owner.type === "Asset" && n.owner.id === asset.id).length],
            ["costs", "Costs", CircleDollarSign, costs.rows.length],
            ["linked", "Linked items", Link2, undefined],
          ] as const
        ).map(([id, label, Icon, count]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setTab(id);
              if (id !== "history" && id !== "reports") onOpenRecord(undefined);
              else if (id !== tab) onOpenRecord(undefined);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium cursor-pointer ${tab === id ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}
          >
            <Icon className="w-3.5 h-3.5" /> {label}
            {count !== undefined && count > 0 && <span className="font-mono text-zinc-500">{count}</span>}
          </button>
        ))}
      </div>

      {(tab === "history" || tab === "reports") && record && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" onClick={() => onOpenRecord(undefined)} className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-zinc-100 cursor-pointer">
                <ArrowLeft className="w-3.5 h-3.5" /> {tab === "reports" ? "All reports" : "All history"}
              </button>
              <span className="flex-1" />
              {record.active && (can(db, "calibrate") || can(db, "review")) && (
                <button
                  type="button"
                  onClick={() => setRecordAction({ kind: "reopen", r: record })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
                  title="Open its readings again to correct them; the original is kept"
                >
                  <Pencil className="w-3.5 h-3.5" /> Reopen to correct
                </button>
              )}
              {record.active && can(db, "review") && (
                <button
                  type="button"
                  onClick={() => setRecordAction({ kind: "void", r: record })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                  title="Entered in error: kept, marked void"
                >
                  <Ban className="w-3.5 h-3.5" /> Void
                </button>
              )}
              {record.needsReview && (
                <button type="button" onClick={() => setReviewing(record)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-500/15 border border-orange-500/40 text-orange-200 hover:bg-orange-500/25 cursor-pointer">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Mark reviewed
                </button>
              )}
            </div>
            {!record.active && (
              <p className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-200">
                {record.correctedBy ? (
                  <>
                    Corrected by{" "}
                    <button type="button" onClick={() => onOpenRecord(record.correctedBy!)} className="underline cursor-pointer">
                      {db.records.find((r) => r.recordId === record.correctedBy)?.certNumber ?? record.correctedBy}
                    </button>
                    . Kept as it was for the record; the corrected one counts.
                  </>
                ) : (
                  <>Void: {record.voidReason}. Kept for the record; it doesn't count.</>
                )}
              </p>
            )}
            {record.corrects && (
              <p className="p-3 rounded-lg border border-sky-500/40 bg-sky-500/10 text-sky-200">
                Corrects {db.records.find((r) => r.recordId === record.corrects)?.certNumber ?? record.corrects}: {record.correctionNote}
              </p>
            )}
            <CertificateView record={record} />
          </div>
      )}
      {tab === "history" && !record && (
        <HistoryList asset={asset} records={allRecords} draftId={draft?.id} onOpenRecord={onOpenRecord} onReview={setReviewing} onShowAudit={() => props.onShowAudit(asset.id, asset.name)} />
      )}
      {tab === "reports" && !record && <ReportsList records={records} onOpenRecord={onOpenRecord} />}
      {tab === "uselog" && <UseLogPanel asset={asset} />}
      {tab === "files" && <FilesPanel asset={asset} records={records} />}
      {tab === "notes" && <NotesPanel assetId={asset.id} />}
      {tab === "costs" && <CostsPanel costs={costs} onOpenPo={props.onOpenPo} />}
      {tab === "linked" && (
        <LinkedPanel
          asset={asset}
          records={records}
          sheets={sheets.map((x) => ({ ...x.t, score: x.score }))}
          today={today}
          assets={assets}
          {...props}
        />
      )}

      {loanAction === "out" && <CheckOutModal asset={asset} onClose={() => setLoanAction(null)} />}
      {loanAction === "in" && <CheckInModal asset={asset} onClose={() => setLoanAction(null)} />}
      {moving && <MoveAssetsModal assetIds={[asset.id]} onClose={() => setMoving(false)} />}
      {labelOpen && <LabelPrintModal asset={asset} onClose={() => setLabelOpen(false)} />}
      {dateAction && <DateActionModal kind={dateAction} asset={asset} today={today} onClose={() => setDateAction(null)} />}
      <ReasonModal
        open={recordAction !== null}
        title={recordAction?.kind === "reopen" ? `Reopen ${recordAction.r.certNumber} to correct it?` : `Void ${recordAction?.r.certNumber}?`}
        message={
          recordAction?.kind === "reopen"
            ? "Its readings open again in the calibration screen. Finalizing makes a corrected record with the same date and a revised certificate number; this one is kept, marked corrected."
            : "For a record entered in error. It's kept, marked void, and no longer counts; if it was the latest, the gauge goes back to the calibration before it."
        }
        confirmLabel={recordAction?.kind === "reopen" ? "Reopen" : "Void it"}
        fieldLabel={recordAction?.kind === "reopen" ? "What needs correcting, and why" : "Why it's void"}
        tone={recordAction?.kind === "reopen" ? "primary" : "danger"}
        onClose={() => setRecordAction(null)}
        onSubmit={async (note) => {
          const a = recordAction!;
          if (a.kind === "void") return withToast(api.voidRecord(a.r.recordId, note), "Record voided");
          await withToast(api.reopenRecord(a.r.recordId, note), "Reopened for correction");
          props.onStartCalibration(asset.id);
        }}
      />
      <ReasonModal
        open={reviewing !== null}
        title={`Mark ${reviewing?.certNumber} reviewed?`}
        message="Say what you checked. The record keeps its flags; the asset stops showing Needs review."
        confirmLabel="Mark reviewed"
        fieldLabel="What you checked"
        tone="primary"
        onClose={() => setReviewing(null)}
        onSubmit={(note) => withToast(api.markRecordReviewed(reviewing!.recordId, note), "Marked reviewed")}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// History: calibrations (click for the certificate) and other events, newest first (D7 step 4)
// ---------------------------------------------------------------------------------------------

function HistoryList({
  asset,
  records,
  draftId,
  onOpenRecord,
  onReview,
  onShowAudit,
}: {
  asset: AssetView;
  records: CalibrationRecord[];
  draftId?: string;
  onOpenRecord: (id: string) => void;
  onReview: (r: CalibrationRecord) => void;
  onShowAudit: () => void;
}) {
  const db = useDb();
  const fd = useFormatDate();
  const [showEvents, setShowEvents] = useState(true);
  // Events about this asset from the audit log; certify entries are shown as the records themselves.
  const events = db.auditLog.filter(
    (e: AuditRevision) => auditAboutAsset(db, e, asset.id) && !(e.entityType === "Calibration Record" && e.action === "Certified")
  );
  type Item = { at: string; kind: "record"; r: CalibrationRecord } | { at: string; kind: "event"; e: AuditRevision };
  const items: Item[] = [
    ...records.map((r) => ({ at: `${r.date} ${r.createdAt.slice(11)}`, kind: "record" as const, r })),
    ...(showEvents ? events.map((e) => ({ at: e.timestamp, kind: "event" as const, e })) : []),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-zinc-400">
          {records.filter((r) => r.active).length} calibration{records.filter((r) => r.active).length === 1 ? "" : "s"}
          {showEvents && `, ${events.length} other event${events.length === 1 ? "" : "s"}`}
        </span>
        <span className="flex items-center gap-4">
          <button type="button" onClick={onShowAudit} className="text-indigo-300 hover:text-indigo-200 cursor-pointer">
            Full history in Audit
          </button>
          <Toggle checked={showEvents} onChange={setShowEvents} label="Show other events" />
        </span>
      </div>
      {draftId && (
        <div className="px-4 py-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 text-emerald-200">
          A calibration is in progress ({draftId}). Use Resume calibration to carry on.
        </div>
      )}
      <div className="rounded-xl border border-zinc-800/80 divide-y divide-zinc-800/70 bg-zinc-900/30">
        {items.map((it, i) =>
          it.kind === "record" ? (
            <button
              key={`r-${it.r.recordId}`}
              type="button"
              onClick={() => onOpenRecord(it.r.recordId)}
              className="w-full text-left px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 hover:bg-zinc-800/40 cursor-pointer"
            >
              <span className="font-mono text-zinc-300 w-24">{fd(it.r.date)}</span>
              <span className="inline-flex items-center gap-1.5">
                {it.r.overallStatus === "Fail" ? <XCircle className="w-3.5 h-3.5 text-rose-400" /> : <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                <span className="text-zinc-100 font-medium">Calibration · {it.r.overallStatus}</span>
              </span>
              {it.r.asFoundStatus === "Out of Tolerance" && <span className="text-rose-300">found OOT</span>}
              {(it.r.warningCount ?? 0) > 0 && <span className="text-amber-300">{it.r.warningCount} warning</span>}
              {(it.r.reviewCount ?? 0) > 0 && (
                <span className={it.r.needsReview ? "text-orange-400 font-medium" : "text-zinc-400"}>
                  {it.r.reviewCount} review{it.r.needsReview ? "" : " (cleared)"}
                </span>
              )}
              <span className="text-zinc-400">
                {it.r.performedByContractorId ? db.contractors.find((c) => c.id === it.r.performedByContractorId)?.name : it.r.technician}
              </span>
              {it.r.correctedBy && <span className="px-1.5 rounded bg-amber-500/15 text-amber-300">Corrected</span>}
              {it.r.voidReason && <span className="px-1.5 rounded bg-rose-500/15 text-rose-300">Void</span>}
              {it.r.corrects && <span className="px-1.5 rounded bg-sky-500/15 text-sky-300">Correction</span>}
              <span className={`font-mono ml-auto ${it.r.active ? "text-indigo-300" : "text-zinc-500 line-through"}`}>{it.r.certNumber}</span>
              {it.r.needsReview && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    onReview(it.r);
                  }}
                  className="px-2 py-0.5 rounded-md bg-orange-500/15 text-orange-200 hover:bg-orange-500/25"
                >
                  Mark reviewed
                </span>
              )}
            </button>
          ) : (
            <div key={`e-${it.e.id}-${i}`} className="px-4 py-2 flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-zinc-400">
              <span className="font-mono w-24">{it.e.timestamp.slice(0, 10)}</span>
              <span className="text-zinc-300">
                {it.e.entityType === "Asset" ? "" : `${it.e.entityType} · `}
                {it.e.action}
              </span>
              <span className="min-w-0 flex-1 truncate" title={it.e.changes.map((c) => `${c.field}: ${c.oldValue} → ${c.newValue}`).join("\n")}>
                {it.e.changes
                  .slice(0, 3)
                  .map((c) => `${c.field}: ${c.oldValue === "—" ? "" : `${c.oldValue} → `}${c.newValue}`)
                  .join(" · ")}
                {it.e.changes.length > 3 && ` · +${it.e.changes.length - 3} more`}
              </span>
              <span>{it.e.actor}</span>
            </div>
          )
        )}
        {items.length === 0 && <div className="px-4 py-8 text-center text-zinc-500">No history yet.</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Files: the asset's own and those on its records (H2 step 5)
// ---------------------------------------------------------------------------------------------

const FILE_KINDS: AttachmentKind[] = ["Manual", "Datasheet", "Certificate", "SOP", "Photo", "Email", "Invoice", "Receipt", "Other"];

function FilesPanel({ asset, records }: { asset: AssetView; records: CalibrationRecord[] }) {
  const db = useDb();
  const [kind, setKind] = useState<string>("");
  const [showInactive, setShowInactive] = useState(false);
  const [pending, setPending] = useState<{ file: File; kind: AttachmentKind; note: string }[]>([]);
  const recordIds = new Set(records.map((r) => r.recordId));
  const files = db.attachments
    .filter((a) => (a.owner.type === "Asset" && a.owner.id === asset.id) || (a.owner.type === "Calibration Record" && recordIds.has(a.owner.id)))
    .filter((a) => showInactive || a.active)
    .filter((a) => !kind || a.kind === kind)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const upload = async () => {
    for (const p of pending) await api.addAttachment({ type: "Asset", id: asset.id }, p.file, p.kind, p.note.trim() || undefined);
    setPending([]);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={kind} onChange={(e) => setKind(e.target.value)} className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" aria-label="Type">
          <option value="">All types</option>
          {FILE_KINDS.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <Toggle checked={showInactive} onChange={setShowInactive} label="Show removed" />
      </div>
      <div className="rounded-xl border border-zinc-800/80 divide-y divide-zinc-800/70">
        {files.map((f) => {
          const fromRecord = f.owner.type === "Calibration Record";
          return (
            <div key={f.id} className={`px-4 py-2 flex flex-wrap items-center gap-3 ${f.active ? "" : "opacity-50"}`}>
              <AttachmentLink attachment={f} />
              <span className="px-1.5 rounded bg-zinc-800 text-zinc-300">{f.kind}</span>
              {fromRecord && <span className="text-zinc-500">on {f.owner.id}</span>}
              {f.note && <span className="text-zinc-400 truncate">{f.note}</span>}
              <span className="ml-auto text-zinc-500">
                {userName(db, f.createdBy)} · {f.createdAt.slice(0, 10)}
              </span>
              {f.active && (
                <button
                  type="button"
                  title="Remove (kept in history)"
                  onClick={() => withToast(api.removeAttachment(f.id), `${f.fileName} removed`).catch(() => {})}
                  className="text-zinc-500 hover:text-rose-300 cursor-pointer"
                  aria-label={`Remove ${f.fileName}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })}
        {files.length === 0 && <div className="px-4 py-6 text-center text-zinc-500">No files{kind ? ` of type ${kind}` : ""}.</div>}
      </div>
      <div className="space-y-2">
        {pending.map((p, i) => (
          <PendingFileRow
            key={i}
            file={p.file}
            onRemove={() => setPending((l) => l.filter((_, j) => j !== i))}
            extra={
              <>
                <input
                  value={p.note}
                  placeholder="Note"
                  onChange={(e) => setPending((l) => l.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))}
                  className="h-6 w-48 px-1.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-100"
                />
                <select
                  value={p.kind}
                  onChange={(e) => setPending((l) => l.map((x, j) => (j === i ? { ...x, kind: e.target.value as AttachmentKind } : x)))}
                  className="h-6 px-1.5 rounded bg-zinc-900 border border-zinc-800 text-indigo-300"
                  aria-label="File type"
                >
                  {FILE_KINDS.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </>
            }
          />
        ))}
        <FilePicker
          multiple
          label="Add files"
          hint="Manuals, certificates, photos, saved emails (.eml, .msg or PDF)… or drop them here"
          onFiles={(fs) => setPending((l) => [...l, ...fs.map((file) => ({ file, kind: guessKind(file.name), note: "" }))])}
        />
        {pending.length > 0 && (
          <div className="flex justify-end">
            <button type="button" onClick={() => void withToast(upload(), `${pending.length} file(s) added`).catch(() => {})} className="px-3.5 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
              Save {pending.length} file{pending.length === 1 ? "" : "s"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function guessKind(name: string): AttachmentKind {
  const n = name.toLowerCase();
  if (/\.(eml|msg)$/.test(n)) return "Email";
  if (/invoice/.test(n)) return "Invoice";
  if (/receipt/.test(n)) return "Receipt";
  if (/cert|calib/.test(n)) return "Certificate";
  if (/manual|guide/.test(n)) return "Manual";
  if (/datasheet|spec/.test(n)) return "Datasheet";
  if (/\.(jpe?g|png|heic|webp)$/.test(n)) return "Photo";
  return "Other";
}

// ---------------------------------------------------------------------------------------------
// Notes (I2)
// ---------------------------------------------------------------------------------------------

function NotesPanel({ assetId }: { assetId: string }) {
  const db = useDb();
  const [text, setText] = useState("");
  const [channel, setChannel] = useState<Note["channel"] | "">("");
  const [file, setFile] = useState<File | null>(null);
  const notes = db.notes.filter((n) => n.active && n.owner.type === "Asset" && n.owner.id === assetId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const add = () =>
    withToast(api.addNote({ type: "Asset", id: assetId }, text, channel || undefined, file ?? undefined), "Note added")
      .then(() => {
        setText("");
        setFile(null);
        setChannel("");
      })
      .catch(() => {});

  return (
    <div className="space-y-3">
      <div className="p-3 rounded-xl border border-zinc-800 bg-zinc-900/40 space-y-2">
        <textarea
          rows={3}
          value={text}
          placeholder="Phone call with the vendor, an email summary, something seen on the bench…"
          onChange={(e) => setText(e.target.value)}
          className="w-full px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
        />
        <div className="flex flex-wrap items-center gap-2">
          <select value={channel} onChange={(e) => setChannel(e.target.value as Note["channel"] | "")} className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" aria-label="Kind of note">
            <option value="">General note</option>
            <option>Email</option>
            <option>Phone</option>
            <option>Portal</option>
            <option>Bench Note</option>
          </select>
          {file ? (
            <PendingFileRow file={file} onRemove={() => setFile(null)} />
          ) : (
            <FilePicker compact label="Attach" hint="optional" onFiles={(f) => setFile(f[0])} />
          )}
          <button
            type="button"
            disabled={!text.trim() && !file}
            onClick={() => void add()}
            className="ml-auto px-3.5 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
          >
            Add note
          </button>
        </div>
      </div>
      {notes.map((n) => (
        <div key={n.id} className="p-3 rounded-xl border border-zinc-800/80 bg-zinc-900/30 space-y-1">
          <div className="flex items-center gap-2 text-zinc-500">
            {n.channel && <span className="px-1.5 rounded bg-zinc-800 text-zinc-300">{n.channel}</span>}
            <span>
              {userName(db, n.createdBy)} · {n.createdAt.slice(0, 16)}
            </span>
            <button
              type="button"
              title="Remove (kept in history)"
              onClick={() => withToast(api.removeNote(n.id), "Note removed").catch(() => {})}
              className="ml-auto text-zinc-500 hover:text-rose-300 cursor-pointer"
              aria-label="Remove note"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          {n.text && <p className="text-zinc-100 whitespace-pre-wrap">{n.text}</p>}
          {n.attachmentId && <AttachmentLink attachment={db.attachments.find((a) => a.id === n.attachmentId)} />}
        </div>
      ))}
      {notes.length === 0 && <p className="text-zinc-500">No notes yet.</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Linked items (H1 steps 4-5): everything this asset touches, one click away
// ---------------------------------------------------------------------------------------------

function LinkedPanel({
  asset,
  records,
  sheets,
  today,
  assets,
  onOpenContractor,
  onOpenSheet,
  onMakeSheet,
  onOpenAsset,
  onOpenUncertainty,
  onOpenRecord,
  onOpenWorkOrder,
}: Props & {
  asset: AssetView;
  records: CalibrationRecord[];
  sheets: (ReturnType<typeof useDb>["templates"][number] & { score: number })[];
  today: string;
  assets: AssetView[];
}) {
  const db = useDb();
  const fd = useFormatDate();
  const assigned = db.contractors.find((c) => c.id === asset.assignedContractorId);
  const sendOuts = db.sendOuts.filter((s) => s.lines.some((l) => l.assetId === asset.id)).sort((a, b) => b.sentDate.localeCompare(a.sentDate));
  const workOrders = db.workOrders.filter((w) => w.lines.some((l) => l.assetId === asset.id));
  const last = records.find((r) => r.testPoints.length > 0);
  const stdsUsed = last ? Array.from(new Set(last.testPoints.flatMap((p) => stdsOfPoint(p)))) : [];
  const tableStatus = asset.isStandard ? uncertaintyTableStatus(db, asset.id, today) : undefined;
  // For a standard: every unit calibrated with it (what to check if it's found out of tolerance).
  const calibratedWithThis = asset.isStandard
    ? Array.from(
        new Map(
          db.records
            .filter((r) => r.active && r.testPoints.some((p) => stdsOfPoint(p).includes(asset.id)))
            .sort((a, b) => b.date.localeCompare(a.date))
            .map((r) => [r.assetId, r] as const)
        ).values()
      )
    : [];

  const Group = ({ title, icon: Icon, children, count }: { title: string; icon: typeof Building2; children: React.ReactNode; count?: number }) => (
    <section className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2">
      <h3 className="flex items-center gap-1.5 font-semibold text-zinc-300">
        <Icon className="w-3.5 h-3.5 text-indigo-400" /> {title}
        {count !== undefined && <span className="font-mono text-zinc-500 font-normal">{count}</span>}
      </h3>
      {children}
    </section>
  );
  const link = "text-indigo-300 hover:underline cursor-pointer text-left";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Group title="Contractor" icon={Building2}>
        {assigned ? (
          <button type="button" onClick={() => onOpenContractor(assigned.id)} className={link}>
            {assigned.name}
          </button>
        ) : (
          <p className="text-zinc-500">Calibrated in house.</p>
        )}
        {sendOuts.map((s) => {
          const line = s.lines.find((l) => l.assetId === asset.id)!;
          return (
            <p key={s.id} className="text-zinc-400">
              <button type="button" onClick={() => onOpenContractor(s.contractorId)} className={`${link} font-mono`}>
                {s.number}
              </button>{" "}
              sent {s.sentDate} · {line.receivedAt ? `back ${line.receivedAt}` : line.cancelledReason ? "cancelled" : "out now"}
            </p>
          );
        })}
      </Group>

      <Group title="Calibration sheets" icon={FileSpreadsheet} count={sheets.length}>
        {sheets.map((t) => {
          const proc = db.procedures.find((p) => p.id === t.procedureId);
          return (
            <div key={t.id}>
              <button type="button" onClick={() => onOpenSheet(t.id)} className={link}>
                {t.name} · Rev {t.revision}
              </button>
              <span className="text-zinc-500"> {t.score === 3 ? "made for this model" : t.score === 2 ? "all models of its sub-discipline" : "same sub-discipline"}</span>
              {proc && (
                <span className="block text-zinc-400">
                  <BookOpen className="inline w-3 h-3 mr-1" />
                  {proc.number} Rev {proc.revision || "—"} · {proc.title}
                </span>
              )}
            </div>
          );
        })}
        {!sheets.some((t) => t.score >= 2) && (
          <button type="button" onClick={() => onMakeSheet(asset)} className={link}>
            Make a sheet for {asset.manufacturer} {asset.model}
          </button>
        )}
      </Group>

      {stdsUsed.length > 0 && (
        <Group title="Standards used on its last calibration" icon={ClipboardList}>
          {stdsUsed.map((id) => {
            const s = assets.find((a) => a.id === id);
            return (
              <p key={id}>
                <button type="button" onClick={() => onOpenAsset(id)} className={`${link} font-mono`}>
                  {id}
                </button>{" "}
                <span className="text-zinc-400">
                  {s ? `${s.manufacturer} ${s.model}` : ""} · {standardHas17025(db, id) ? "17025" : "no 17025"}
                </span>
              </p>
            );
          })}
        </Group>
      )}

      {asset.isStandard && tableStatus && (
        <Group title="Uncertainty table" icon={Sigma}>
          <p className="text-zinc-300">
            {tableStatus.table ? `v${tableStatus.table.tableVersion}, ${tableStatus.table.entries.filter((e) => e.active).length} entries, effective ${tableStatus.table.effectiveDate}` : "No table yet."}{" "}
            <span className={tableStatus.status === "OK" ? "text-emerald-400" : "text-amber-300"}>· {tableStatus.status}</span>
          </p>
          {tableStatus.issues.map((i, k) => (
            <p key={k} className="text-zinc-400">
              <AlertTriangle className="inline w-3 h-3 mr-1 text-amber-400" />
              {i.text}
            </p>
          ))}
          {tableStatus.table?.entries
            .filter((e) => e.active)
            .map((e) => (
              <p key={e.id} className="font-mono text-zinc-400">
                {e.functionName}
                {e.withStandards?.length ? ` with ${e.withStandards.join(", ")}` : ""} {e.rangeLow}–{e.rangeHigh} {e.unit}: {e.liveBudget ? `live from ${e.liveBudget.id} (${e.cpuSpec} at defaults)` : e.cpuSpec} (k={e.k})
              </p>
            ))}
          {db.uncertaintyBudgets.filter((b) => b.active && b.standardAssetId === asset.id).length > 0 && (
            <p className="text-zinc-400">
              Budgets:{" "}
              {db.uncertaintyBudgets
                .filter((b) => b.active && b.standardAssetId === asset.id)
                .map((b) => `${b.id} ${b.name} (v${b.version})`)
                .join("; ")}
            </p>
          )}
          <button type="button" onClick={onOpenUncertainty} className={link}>
            Open in Uncertainty Tables
          </button>
        </Group>
      )}

      {asset.isStandard && (
        <Group title="Calibrated with this standard" icon={Link2} count={calibratedWithThis.length}>
          <p className="text-zinc-500">The latest calibration of each unit that used it; check these if it's found out of tolerance.</p>
          {calibratedWithThis.map((r) => (
            <p key={r.assetId}>
              <button type="button" onClick={() => onOpenAsset(r.assetId)} className={`${link} font-mono`}>
                {r.assetId}
              </button>{" "}
              <span className="text-zinc-400">
                {r.assetName} · {fd(r.date)} · {r.overallStatus}
              </span>
            </p>
          ))}
          {!calibratedWithThis.length && <p className="text-zinc-500">None yet.</p>}
        </Group>
      )}

      <Group title="Calibration records" icon={History} count={records.length}>
        {records.slice(0, 8).map((r) => (
          <p key={r.recordId}>
            <button type="button" onClick={() => onOpenRecord(r.recordId)} className={`${link} font-mono`}>
              {r.certNumber}
            </button>{" "}
            <span className="text-zinc-400">
              {fd(r.date)} · {r.overallStatus}
            </span>
          </p>
        ))}
        {records.length > 8 && <p className="text-zinc-500">…and {records.length - 8} more in History.</p>}
        {!records.length && <p className="text-zinc-500">None yet.</p>}
      </Group>

      {workOrders.length > 0 && (
        <Group title="Work orders" icon={ClipboardList} count={workOrders.length}>
          {workOrders.map((w) => (
            <p key={w.id} className="text-zinc-300">
              <button type="button" onClick={() => onOpenWorkOrder(w.id)} className="font-mono text-indigo-300 hover:underline cursor-pointer">
                {w.number}
              </button>{" "}
              · {fd(w.plannedDate)} · {w.status}
              {w.contractorId ? " · send-out" : ""}
            </p>
          ))}
        </Group>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Costs (Part F step 8): everything spent on this asset, from purchase orders
// ---------------------------------------------------------------------------------------------

function CostsPanel({ costs, onOpenPo }: { costs: ReturnType<typeof assetCosts>; onOpenPo: (id: string) => void }) {
  const db = useDb();
  const fd = useFormatDate();
  const m = (c: number) => formatMoney(c, db.settings.currencySymbol);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <div className="px-4 py-3 rounded-xl bg-zinc-900/50 border border-zinc-800/80">
          <div className="text-zinc-400">Spent</div>
          <div className="text-xl font-mono font-semibold text-zinc-100">{m(costs.spent)}</div>
        </div>
        <div className="px-4 py-3 rounded-xl bg-zinc-900/50 border border-zinc-800/80">
          <div className="text-zinc-400">On order</div>
          <div className="text-xl font-mono font-semibold text-zinc-300">{m(costs.onOrder)}</div>
        </div>
        <p className="self-center text-zinc-500 max-w-md">From purchase-order lines for this asset: its purchase, outside calibrations, repairs. Received lines count as spent.</p>
      </div>
      {costs.rows.length === 0 ? (
        <p className="p-6 rounded-xl bg-zinc-900/40 border border-zinc-800/80 text-center text-zinc-500">No costs recorded yet. Raise a PO for a calibration or repair and tie its line to this asset.</p>
      ) : (
        <div className="rounded-xl border border-zinc-800 overflow-hidden">
          <table className="w-full">
            <thead className="bg-zinc-900/70 text-zinc-400 text-left">
              <tr>
                {["Date", "Kind", "What", "Vendor", "From", "Invoice", "Amount"].map((h) => (
                  <th key={h} className={`px-4 py-2 font-medium ${h === "Amount" ? "text-right" : ""}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {costs.rows.map((r, i) => (
                <tr key={i} className={r.received ? "" : "text-zinc-400"}>
                  <td className="px-4 py-2 whitespace-nowrap">{fd(r.date)}</td>
                  <td className="px-4 py-2">{r.kind}</td>
                  <td className="px-4 py-2 text-zinc-200">
                    {r.description}
                    {!r.received && <span className="ml-1.5 text-amber-300">(on order)</span>}
                  </td>
                  <td className="px-4 py-2">{r.vendorName}</td>
                  <td className="px-4 py-2">
                    {r.poId ? (
                      <button type="button" onClick={() => onOpenPo(r.poId!)} className="font-mono text-indigo-300 hover:underline cursor-pointer">
                        {r.source}
                      </button>
                    ) : (
                      <span className="font-mono">{r.source}</span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-zinc-400">{r.invoiceStatus ?? "—"}</td>
                  <td className="px-4 py-2 text-right font-mono text-zinc-100">{m(r.amountCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Calibration reports: just the certificates, newest first, easy to find and print
// ---------------------------------------------------------------------------------------------

function ReportsList({ records, onOpenRecord }: { records: CalibrationRecord[]; onOpenRecord: (id: string) => void }) {
  const db = useDb();
  const fd = useFormatDate();
  const list = [...records].sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  if (!list.length) return <p className="p-6 rounded-xl bg-zinc-900/40 border border-zinc-800/80 text-center text-zinc-500">No calibration reports yet.</p>;
  return (
    <div className="rounded-xl border border-zinc-800 overflow-hidden">
      <table className="w-full">
        <thead className="bg-zinc-900/70 text-zinc-400 text-left">
          <tr>
            {["Date", "Certificate", "Result", "As found", "Calibrated by", "Sheet", ""].map((h, i) => (
              <th key={i} className="px-4 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800/70">
          {list.map((r) => {
            const tpl = [...db.templates, ...db.templateHistory].find((t) => t.id === r.templateId && t.revision === r.templateRevision);
            const file = db.attachments.find((a) => a.active && a.owner.type === "Calibration Record" && a.owner.id === r.recordId && a.kind === "Certificate");
            return (
              <tr key={r.recordId} onClick={() => onOpenRecord(r.recordId)} className="cursor-pointer hover:bg-zinc-800/40">
                <td className="px-4 py-2.5 font-mono text-zinc-300 whitespace-nowrap">{fd(r.date)}</td>
                <td className="px-4 py-2.5 font-mono text-indigo-300">{r.certNumber}</td>
                <td className="px-4 py-2.5">
                  <span className={`inline-flex items-center gap-1 ${r.overallStatus === "Fail" ? "text-rose-300" : "text-emerald-300"}`}>
                    {r.overallStatus === "Fail" ? <XCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />} {r.overallStatus}
                  </span>
                  {r.needsReview && <span className="ml-2 text-orange-300">needs review</span>}
                </td>
                <td className={`px-4 py-2.5 ${r.asFoundStatus === "Out of Tolerance" ? "text-rose-300" : "text-zinc-300"}`}>{r.asFoundStatus}</td>
                <td className="px-4 py-2.5 text-zinc-300">{r.performedByContractorId ? db.contractors.find((c) => c.id === r.performedByContractorId)?.name : r.technician}</td>
                <td className="px-4 py-2.5 text-zinc-400">{tpl ? `${tpl.name} · Rev ${tpl.revision}` : file ? `Vendor cert: ${file.fileName}` : "—"}</td>
                <td className="px-4 py-2.5 text-right text-indigo-300 whitespace-nowrap">Open report →</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Extend the due date (reason required), or open a sealed gauge (its period starts that day). */
function DateActionModal({ kind, asset, today, onClose }: { kind: "extend" | "unseal"; asset: AssetView; today: string; onClose: () => void }) {
  const fd = useFormatDate();
  const base = asset.dueDate && asset.dueDate > today ? asset.dueDate : today;
  const plusDays = (d: string, n: number) => {
    const [y, m, dd] = d.split("-").map(Number);
    const t = new Date(y, m - 1, dd + n);
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
  };
  const [date, setDate] = useState(kind === "extend" ? addMonths(base, 1) : today);
  const [reason, setReason] = useState("");
  const [busy, whileBusy] = useBusy();
  const ok = kind === "unseal" ? Boolean(date) : Boolean(date && reason.trim() && (!asset.dueDate || date > asset.dueDate));
  const go = () =>
    whileBusy(async () => {
      if (!ok || busy) return;
      if (kind === "extend") await withToast(api.extendDueDate(asset.id, date, reason), `${asset.id} extended to ${fd(date)}`);
      else await withToast(api.unsealAsset(asset.id, date), `${asset.id} opened; its calibration period starts ${fd(date)}`);
      onClose();
    });
  const cell = "h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100";
  return (
    <Modal open onRequestClose={onClose} size="sm" labelledBy="date-action-title">
      <div className="p-5 space-y-4 text-xs">
        <div>
          <h2 id="date-action-title" className="text-sm font-semibold text-zinc-100">
            {kind === "extend" ? `Extend ${asset.id}` : `Open the seal on ${asset.id}`}
          </h2>
          <p className="text-zinc-400 mt-1">
            {kind === "extend"
              ? `Due ${asset.dueDate ? fd(asset.dueDate) : "—"}. The extension and its reason are logged and shown on the asset.`
              : `Sealed since ${asset.sealedSince ? fd(asset.sealedSince) : "—"}. Its ${asset.intervalMonths}-month calibration period starts on the day it's opened.`}
          </p>
        </div>
        <label className="block space-y-1">
          <span className="block text-zinc-400">{kind === "extend" ? "New due date" : "Opened on"}</span>
          <input type="date" aria-label={kind === "extend" ? "New due date" : "Opened on"} value={date} onChange={(e) => setDate(e.target.value)} className={`${cell} w-full`} />
        </label>
        {kind === "extend" && (
          <>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={() => setDate(plusDays(base, 14))} className="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                +2 weeks
              </button>
              <button type="button" onClick={() => setDate(addMonths(base, 1))} className="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                +1 month
              </button>
              <button type="button" onClick={() => setDate(addMonths(base, 3))} className="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                +3 months
              </button>
            </div>
            <label className="block space-y-1">
              <span className="block text-zinc-400">Reason *</span>
              <textarea
                aria-label="Reason"
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. In use on a production run until the 20th; quality approved the extension"
                className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
              />
            </label>
          </>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Cancel
          </button>
          <button type="button" disabled={!ok || busy} onClick={() => void go()} className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer">
            {kind === "extend" ? "Extend" : "Open and start the period"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
