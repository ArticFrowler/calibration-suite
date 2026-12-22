import { useState } from "react";
import { Copy, Pencil, RotateCcw, Archive, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Select } from "./ui/Field";
import { SheetPreview } from "./SheetPreview";
import { formatMinutes } from "../utils/planning";
import { AttachmentLink } from "./ui/FilePicker";
import { CalibrationSheetTemplate } from "../types/metrology";
import { useDb } from "../data/hooks";
import { templatePointCount, templateRevisions, templateUsage } from "../data/views";

/**
 * Opens a sheet read-only (D4 step 7) with every saved revision (I1): pick a revision to see
 * exactly what records made on it were run against.
 */
export function TemplateViewModal({
  templateId,
  onClose,
  onEdit,
  onDuplicate,
  onRetire,
  onRestore,
  onOpenAsset,
}: {
  templateId: string;
  onClose: () => void;
  onEdit: (t: CalibrationSheetTemplate) => void;
  onDuplicate: (t: CalibrationSheetTemplate) => void;
  onRetire: (t: CalibrationSheetTemplate) => void;
  onRestore: (t: CalibrationSheetTemplate) => void;
  onOpenAsset: (assetId: string) => void;
}) {
  const db = useDb();
  const revisions = templateRevisions(db, templateId);
  const current = db.templates.find((t) => t.id === templateId);
  const [rev, setRev] = useState(current?.revision ?? revisions[0]?.revision ?? 1);
  const shown = revisions.find((r) => r.revision === rev) ?? revisions[0];
  if (!current || !shown) return null;
  const isCurrent = shown.revision === current.revision;
  const usage = templateUsage(db, templateId);
  const recordsOnRev = db.records.filter((r) => r.templateId === templateId && r.templateRevision === shown.revision).length;
  const typeName = db.taxonomy.find((t) => t.id === shown.typeId);
  const procedure = db.procedures.find((p) => p.id === shown.procedureId);
  const sop = db.attachments.find((a) => a.id === procedure?.sopAttachmentId && a.active);
  const dept = db.departments.find((d) => d.id === shown.departmentId);

  return (
    <Modal open onRequestClose={onClose} size="lg" labelledBy="tpl-view-title">
      <div className="px-6 py-4 border-b border-zinc-800/80 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <span className="text-[0.75rem] font-mono text-indigo-400">
            {current.id} · {shown.archetype}
            {!current.active && <span className="text-zinc-500"> · retired</span>}
          </span>
          <h2 id="tpl-view-title" className="text-base font-semibold text-zinc-100 truncate">
            {shown.name}
          </h2>
          <p className="text-xs text-zinc-400">
            {shown.make} · <span className="font-mono">{shown.model}</span> · {typeName?.name} → {typeName?.subtypes.find((s) => s.id === shown.subtypeId)?.name}
            {dept && ` · ${dept.name}`}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 text-xs">
          <Select value={String(rev)} onChange={(e) => setRev(Number(e.target.value))} aria-label="Revision">
            {revisions.map((r) => (
              <option key={r.revision} value={r.revision}>
                Rev {r.revision}
                {r.revision === current.revision ? " (current)" : ""} — {r.updatedAt.slice(0, 10)}
              </option>
            ))}
          </Select>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          <Info label="Points" value={`${templatePointCount(shown)} in ${shown.sections.length} section${shown.sections.length === 1 ? "" : "s"}`} />
          <Info
            label="Procedure"
            value={procedure ? `${procedure.number} Rev ${procedure.revision || "—"}` : "—"}
            extra={
              procedure ? (
                <>
                  <span className="block text-zinc-400 truncate">{procedure.title}</span>
                  {sop && <AttachmentLink attachment={sop} />}
                </>
              ) : undefined
            }
          />
          <Info label="Recommended standard" value={shown.recommendedStandardId ? `${shown.recommendedStandardId} ${db.assets.find((a) => a.id === shown.recommendedStandardId)?.model ?? ""}` : "—"} />
          <Info label="Time per unit" value={shown.minutesPerUnit ? formatMinutes(shown.minutesPerUnit) : "Not set"} />
          <Info
            label={`Rev ${shown.revision}`}
            value={`${shown.updatedAt.slice(0, 16)} by ${db.users.find((u) => u.id === shown.updatedBy)?.name ?? shown.updatedBy}`}
            extra={shown.revisionNote ? <span className="text-zinc-300">{shown.revisionNote}</span> : undefined}
          />
        </div>

        <div className="p-3 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2">
          <p className="text-zinc-300">
            Used by {usage.assetIds.length} asset{usage.assetIds.length === 1 ? "" : "s"} (this is their best-fitting sheet) ·{" "}
            {usage.recordCount} record{usage.recordCount === 1 ? "" : "s"}
            {!isCurrent && ` (${recordsOnRev} on Rev ${shown.revision})`}
          </p>
          {usage.assetIds.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {usage.assetIds.map((id) => (
                <button key={id} type="button" onClick={() => onOpenAsset(id)} className="px-2 py-0.5 rounded-md bg-zinc-800 hover:bg-zinc-700 font-mono text-indigo-300 cursor-pointer">
                  {id}
                </button>
              ))}
            </div>
          )}
        </div>

        {!isCurrent && (
          <p className="px-3 py-2 rounded-lg border border-amber-500/30 bg-amber-500/5 text-amber-200">
            You're looking at an old revision. New runs use Rev {current.revision}.
          </p>
        )}
        <SheetPreview sections={shown.sections} />
      </div>

      <div className="px-6 py-3 border-t border-zinc-800/80 flex flex-wrap justify-end gap-2 text-xs">
        {current.active ? (
          <button type="button" onClick={() => onRetire(current)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-rose-300 hover:bg-rose-500/10 cursor-pointer">
            <Archive className="w-3.5 h-3.5" /> Retire
          </button>
        ) : (
          <button type="button" onClick={() => onRestore(current)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-emerald-300 hover:bg-zinc-800 cursor-pointer">
            <RotateCcw className="w-3.5 h-3.5" /> Restore
          </button>
        )}
        <button type="button" onClick={() => onDuplicate(shown)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
          <Copy className="w-3.5 h-3.5" /> Duplicate{isCurrent ? "" : ` Rev ${shown.revision}`}
        </button>
        <button
          type="button"
          disabled={!current.active}
          title={current.active ? undefined : "Restore it to edit"}
          onClick={() => onEdit(current)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
        >
          <Pencil className="w-3.5 h-3.5" /> Edit Rev {current.revision}
        </button>
      </div>
    </Modal>
  );
}

function Info({ label, value, extra }: { label: string; value: string; extra?: React.ReactNode }) {
  return (
    <div className="p-3 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-0.5 min-w-0">
      <span className="block text-zinc-500">{label}</span>
      <span className="block text-zinc-100 truncate" title={value}>
        {value}
      </span>
      {extra}
    </div>
  );
}
