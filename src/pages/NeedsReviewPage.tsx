import { useMemo, useState } from "react";
import { CheckCircle2, ClipboardCheck, Flag, ShieldAlert, TriangleAlert } from "lucide-react";
import { ReviewKind } from "../types/metrology";
import { useDb, useFormatDate } from "../data/hooks";
import { ReviewItem, reviewItems } from "../data/reviews";
import { userName } from "../data/views";
import * as api from "../data/api";
import { ReasonModal } from "../components/AssignAssetsModals";
import { withToast } from "../utils/notify";

interface Props {
  onOpenAsset: (assetId: string, recordId?: string) => void;
}

const KINDS: { kind: ReviewKind; icon: React.ReactNode; tone: string; blurb: string }[] = [
  {
    kind: "Flagged readings",
    icon: <Flag className="w-4 h-4" />,
    tone: "text-fuchsia-300",
    blurb: "A reading was in tolerance but too close to a limit to be sure (PoC below the needs-review level).",
  },
  {
    kind: "Out of tolerance",
    icon: <TriangleAlert className="w-4 h-4" />,
    tone: "text-rose-400",
    blurb: "Found out of tolerance or failed. Record what was done about the work measured with it.",
  },
  {
    kind: "Used a failed standard",
    icon: <ShieldAlert className="w-4 h-4" />,
    tone: "text-amber-300",
    blurb: "Calibrated with a standard that was later found out of tolerance, since that standard's last good calibration.",
  },
];

const SUGGESTIONS: Record<ReviewKind, string[]> = {
  "Flagged readings": ["Rechecked the point, within tolerance", "Within process limits, no action", "Shortened the interval"],
  "Out of tolerance": ["Adjusted; no product impact", "Owner notified, parts checked", "Taken out of service"],
  "Used a failed standard": ["Error is small next to the tolerance, no impact", "Re-measured with another standard, no change", "Recalibrated"],
};

/**
 * Needs Review: every calibration record waiting for someone to look at it, grouped by reason.
 * Each can be opened (its certificate in the asset view) and marked reviewed with a note;
 * "Used a failed standard" items can be reviewed together.
 */
export function NeedsReviewPage({ onOpenAsset }: Props) {
  const db = useDb();
  const fd = useFormatDate();
  const [kind, setKind] = useState<ReviewKind | "All">("All");
  const [showDone, setShowDone] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [reviewing, setReviewing] = useState<ReviewItem[] | null>(null);

  const all = useMemo(() => reviewItems(db, showDone), [db, showDone]);
  const open = useMemo(() => all.filter((i) => !i.done), [all]);
  const shown = all.filter((i) => kind === "All" || i.kind === kind);
  const count = (k: ReviewKind) => open.filter((i) => i.kind === k).length;
  const pickedItems = open.filter((i) => picked.includes(i.key));

  return (
    <div className="space-y-5 text-xs">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {KINDS.map((k) => (
          <button
            key={k.kind}
            type="button"
            onClick={() => setKind(kind === k.kind ? "All" : k.kind)}
            className={`p-4 rounded-xl border text-left space-y-1.5 cursor-pointer ${
              kind === k.kind ? "bg-zinc-900 border-indigo-500/60" : "bg-zinc-900/50 border-zinc-800/80 hover:border-zinc-700"
            }`}
          >
            <span className={`flex items-center justify-between ${k.tone}`}>
              <span className="font-semibold">{k.kind}</span>
              {k.icon}
            </span>
            <span className={`block text-2xl font-mono font-semibold ${count(k.kind) ? k.tone : "text-zinc-100"}`}>{count(k.kind)}</span>
            <span className="block text-zinc-500">{k.blurb}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg bg-zinc-900/60 border border-zinc-800 p-0.5">
          {(["All", ...KINDS.map((k) => k.kind)] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`px-3 py-1.5 rounded-md cursor-pointer ${kind === k ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}
            >
              {k}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-zinc-400 cursor-pointer">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} className="accent-indigo-500" />
          Show reviewed
        </label>
        <span className="flex-1" />
        {pickedItems.length > 0 && (
          <button
            type="button"
            onClick={() => setReviewing(pickedItems)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
          >
            <ClipboardCheck className="w-4 h-4" /> Review {pickedItems.length} selected
          </button>
        )}
      </div>

      {shown.length === 0 ? (
        <div className="p-10 rounded-xl bg-zinc-900/40 border border-zinc-800/80 text-center text-zinc-400">
          <CheckCircle2 className="w-6 h-6 mx-auto text-emerald-400 mb-2" />
          Nothing waiting for review{kind !== "All" ? ` under ${kind.toLowerCase()}` : ""}.
        </div>
      ) : (
        <div className="rounded-xl bg-zinc-900/50 border border-zinc-800/80 divide-y divide-zinc-800/70 overflow-hidden">
          {shown.map((item) => {
            const k = KINDS.find((x) => x.kind === item.kind)!;
            const r = item.record;
            const review = item.done
              ? r.reviews?.find((v) => v.kind === item.kind && v.standardRecordId === item.standardRecord?.recordId) ??
                (item.kind === "Flagged readings" && r.reviewedAt ? { by: r.reviewedBy ?? "", at: r.reviewedAt, note: r.reviewNote ?? "" } : undefined)
              : undefined;
            return (
              <div key={item.key} className={`px-4 py-3 flex items-start gap-3 ${item.done ? "opacity-60" : ""}`}>
                <input
                  type="checkbox"
                  aria-label={`Select ${r.certNumber}`}
                  disabled={item.done}
                  checked={picked.includes(item.key)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, item.key] : picked.filter((x) => x !== item.key))}
                  className="mt-1 accent-indigo-500"
                />
                <span className={`mt-0.5 ${k.tone}`}>{k.icon}</span>
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <button type="button" onClick={() => onOpenAsset(r.assetId)} className="font-mono text-indigo-400 hover:underline cursor-pointer">
                      {r.assetId}
                    </button>
                    <span className="text-zinc-100">{r.assetName}</span>
                    <span className="text-zinc-500">
                      {fd(r.date)} · {r.technician} ·{" "}
                      <button type="button" onClick={() => onOpenAsset(r.assetId, r.recordId)} className="font-mono hover:text-zinc-200 hover:underline cursor-pointer">
                        {r.certNumber}
                      </button>
                    </span>
                    <span className={`text-[0.75rem] ${k.tone}`}>{item.kind}</span>
                  </div>
                  <ul className="text-zinc-400 space-y-0.5">
                    {item.details.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                  {item.standardRecord && (
                    <button
                      type="button"
                      onClick={() => onOpenAsset(item.standardRecord!.assetId, item.standardRecord!.recordId)}
                      className="text-indigo-400 hover:underline cursor-pointer"
                    >
                      Open the standard's failed certificate
                    </button>
                  )}
                  {review && (
                    <p className="text-emerald-400/90">
                      Reviewed by {userName(db, review.by)} on {fd(review.at)}: {review.note}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenAsset(r.assetId, r.recordId)}
                    className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    Certificate
                  </button>
                  {!item.done && (
                    <button
                      type="button"
                      onClick={() => setReviewing([item])}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                    >
                      Mark reviewed
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ReasonModal
        open={reviewing !== null}
        title={
          reviewing?.length === 1
            ? `Review ${reviewing[0].record.assetId} (${reviewing[0].kind.toLowerCase()})`
            : `Review ${reviewing?.length ?? 0} items`
        }
        message="Say what you checked or did. It's kept on each record and in the audit history."
        fieldLabel="What you checked"
        confirmLabel="Mark reviewed"
        tone="primary"
        suggestions={reviewing && new Set(reviewing.map((i) => i.kind)).size === 1 ? SUGGESTIONS[reviewing[0].kind] : []}
        onClose={() => setReviewing(null)}
        onSubmit={(note) =>
          withToast(
            api.reviewRecords(
              reviewing!.map((i) => ({ recordId: i.record.recordId, kind: i.kind, standardRecordId: i.standardRecord?.recordId })),
              note
            ),
            reviewing!.length === 1 ? "Marked reviewed" : `${reviewing!.length} items marked reviewed`
          ).then(() => setPicked((p) => p.filter((k) => !reviewing!.some((i) => i.key === k))))
        }
      />
    </div>
  );
}
