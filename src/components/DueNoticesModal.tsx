import { useMemo, useState } from "react";
import { Mail, Send, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { primary, secondary } from "./ui/buttons";
import { useAssetViews, useDb, useFormatDate, useToday } from "../data/hooks";
import { buildNotices, Notice } from "../utils/dueNotices";
import { canSend, openDraft, sendNotices } from "../data/mail";
import * as api from "../data/api";
import { can } from "../data/permissions";
import { notify } from "../utils/notify";
import { useBusy } from "../hooks/useBusy";

/**
 * Emails each department the gauges it has overdue or coming due, in one go: through the mail
 * server when it's set up, otherwise as drafts in the user's mail app.
 */
export function DueNoticesModal({ onClose }: { onClose: () => void }) {
  const db = useDb();
  const views = useAssetViews();
  const today = useToday();
  const fd = useFormatDate();
  const notices = useMemo(() => buildNotices(views, db, db.settings, today, fd), [views, db, today, fd]);
  const ready = notices.filter((n) => !n.problem);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(ready.map((n) => n.departmentId)));
  const [open, setOpen] = useState<string | null>(null);
  const [busy, whileBusy] = useBusy();
  const smtp = canSend(db.settings);
  const chosen = ready.filter((n) => picked.has(n.departmentId));
  const toggle = (id: string) => setPicked((p) => (p.has(id) ? new Set([...p].filter((x) => x !== id)) : new Set([...p, id])));
  const log = (how: "sent" | "drafted", ns: Notice[]) =>
    api.recordNoticesSent(how, ns.map((n) => ({ department: n.department, to: [...n.to, ...n.cc].join(", "), overdue: n.overdue.length, dueSoon: n.dueSoon.length })));

  const go = () =>
    whileBusy(async () => {
      if (smtp) {
        try {
          const r = await sendNotices(db.settings, chosen);
          const ok = chosen.filter((n) => !r.failed.some((f) => n.to.some((t) => f.startsWith(t))));
          if (ok.length) await log("sent", ok);
          if (r.failed.length) notify.error(`${r.sent} sent; these failed: ${r.failed.join("; ")}`);
          else {
            notify.success(`${r.sent} due notice${r.sent === 1 ? "" : "s"} sent`);
            onClose();
          }
        } catch (e) {
          notify.error(e);
        }
        return;
      }
      // Drafts: one after another, a moment apart so the mail app keeps up.
      for (const [i, n] of chosen.entries()) {
        await openDraft(n);
        if (i < chosen.length - 1) await new Promise((r) => setTimeout(r, 900));
      }
      await log("drafted", chosen);
      notify.success(`${chosen.length} draft${chosen.length === 1 ? "" : "s"} opened in your mail app`);
    });

  return (
    <Modal open onRequestClose={onClose} labelledBy="notices-title">
      <div className="flex flex-col max-h-[calc(100vh-6rem)] text-xs">
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center gap-3">
          <Mail className="w-5 h-5 text-indigo-400" />
          <div className="flex-1">
            <h2 id="notices-title" className="text-sm font-semibold text-zinc-100">
              Email due notices
            </h2>
            <p className="text-zinc-500">
              Each department gets its gauges that are overdue or due within {db.settings.noticeDays} days
              {db.settings.noticeCcOwners ? ", with the gauges' owners copied" : ""}.{" "}
              {smtp ? `Sent from ${db.settings.smtpFrom}.` : "They open as drafts in your mail app to look over and send (set up a mail server in Settings → Email to send them straight away)."}
              {db.settings.lastNoticeAt && ` Last sent ${fd(db.settings.lastNoticeAt.slice(0, 10))}.`}
            </p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-6 space-y-2">
          {notices.length === 0 && <p className="p-6 text-center text-zinc-400">Nothing is overdue or due within {db.settings.noticeDays} days.</p>}
          {notices.map((n) => (
            <div key={n.departmentId} className={`rounded-xl border ${n.problem ? "border-amber-500/30 bg-amber-500/5" : "border-zinc-800 bg-zinc-900/50"}`}>
              <div className="flex items-center gap-3 px-4 py-2.5">
                <input
                  type="checkbox"
                  aria-label={`Send to ${n.department}`}
                  disabled={!!n.problem}
                  checked={!n.problem && picked.has(n.departmentId)}
                  onChange={() => toggle(n.departmentId)}
                  className="accent-indigo-500"
                />
                <button type="button" onClick={() => setOpen(open === n.departmentId ? null : n.departmentId)} className="flex-1 min-w-0 text-left cursor-pointer">
                  <span className="block font-semibold text-zinc-100">{n.department}</span>
                  <span className="block text-zinc-500 truncate">
                    {n.problem ?? `To ${n.to.join(", ") || "—"}${n.cc.length ? ` · cc ${n.cc.join(", ")}` : ""}`}
                  </span>
                </button>
                {n.overdue.length > 0 && <span className="px-2 py-0.5 rounded-md bg-orange-500/15 text-orange-300">{n.overdue.length} overdue</span>}
                {n.dueSoon.length > 0 && <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300">{n.dueSoon.length} coming due</span>}
              </div>
              {open === n.departmentId && <pre className="mx-4 mb-3 p-3 rounded-lg bg-zinc-950 text-zinc-300 whitespace-pre-wrap font-mono text-[0.75rem] max-h-72 overflow-y-auto">{n.text}</pre>}
            </div>
          ))}
        </div>
        <div className="px-6 py-3 border-t border-zinc-800 flex items-center gap-2">
          <span className="text-zinc-500">
            {chosen.length} of {notices.length} department{notices.length === 1 ? "" : "s"}
          </span>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={secondary}>
            Close
          </button>
          <button type="button" disabled={busy || !chosen.length || !can(db, "notices")} onClick={() => void go()} className={primary}>
            <Send className="w-3.5 h-3.5" /> {smtp ? `Send ${chosen.length}` : `Open ${chosen.length} draft${chosen.length === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
