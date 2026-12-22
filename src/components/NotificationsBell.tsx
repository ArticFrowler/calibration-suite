import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, BellRing, Check, X } from "lucide-react";
import { Alert, AlertKind } from "../types/metrology";
import * as api from "../data/api";
import { useAlerts, useDb } from "../data/hooks";
import { userName } from "../data/views";
import { notify } from "../utils/notify";

/**
 * Notifications bell (D12), pinned at the bottom left beside the Settings gear.
 * - Count badge of open alerts.
 * - A short pop-up just above the bell when a new alert appears.
 * - Panel: open alerts grouped by kind, most urgent first; click one to open its item;
 *   dismiss one or all of a kind; a Recent section of handled and dismissed alerts.
 * The panel opens upward from the sidebar, so it never covers the title bar.
 */

const KIND_ORDER: AlertKind[] = [
  "Overdue",
  "Out of tolerance",
  "Needs review",
  "Standard not usable",
  "Coming due",
  "Uncertainty table",
  "Contractor accreditation",
  "At contractor too long",
  "Loan overdue",
  "Invoice",
  "Backup",
];

const KIND_DOT: Partial<Record<AlertKind, string>> = {
  Overdue: "bg-orange-400",
  "Out of tolerance": "bg-rose-400",
  "Needs review": "bg-fuchsia-400",
  "Coming due": "bg-amber-400",
};

export function NotificationsBell({ onOpenAlert }: { onOpenAlert: (alert: Alert) => void }) {
  const db = useDb();
  const { open: openAlerts, recent } = useAlerts();
  const [panelOpen, setPanelOpen] = useState(false);
  const [showRecent, setShowRecent] = useState(false);
  const [popup, setPopup] = useState<Alert | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef<Set<string> | null>(null);

  // Pop-up for alerts that appear while the app is open (not the ones there at startup).
  useEffect(() => {
    const keys = new Set(openAlerts.map((a) => a.key));
    if (seen.current) {
      const fresh = openAlerts.find((a) => !seen.current!.has(a.key));
      if (fresh && db.settings.alertPopups) setPopup(fresh);
    }
    seen.current = keys;
  }, [openAlerts, db.settings.alertPopups]);

  useEffect(() => {
    if (!popup) return;
    const t = setTimeout(() => setPopup(null), 6000);
    return () => clearTimeout(t);
  }, [popup]);

  useEffect(() => {
    if (!panelOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setPanelOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPanelOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [panelOpen]);

  const groups = useMemo(() => {
    const map = new Map<AlertKind, Alert[]>();
    for (const a of openAlerts) {
      if (!map.has(a.kind)) map.set(a.kind, []);
      map.get(a.kind)!.push(a);
    }
    return KIND_ORDER.filter((k) => map.has(k)).map((k) => ({ kind: k, alerts: map.get(k)! }));
  }, [openAlerts]);

  const dismiss = (alerts: Alert[]) => api.dismissAlerts(alerts).catch((err) => notify.error(err));
  const count = openAlerts.length;

  const openItem = (a: Alert) => {
    setPanelOpen(false);
    setPopup(null);
    onOpenAlert(a);
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        title="Notifications"
        aria-label={`Notifications (${count})`}
        onClick={() => {
          setPanelOpen((o) => !o);
          setPopup(null);
        }}
        className={`relative p-2 rounded-lg cursor-pointer ${
          panelOpen ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70"
        }`}
      >
        {count > 0 ? <BellRing className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
        {count > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-rose-500 text-white text-[0.6875rem] font-semibold flex items-center justify-center">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>

      {/* Pop-up just above the bell for a new alert */}
      {popup && !panelOpen && (
        <button
          type="button"
          onClick={() => openItem(popup)}
          className="absolute bottom-full left-0 mb-2 w-64 text-left rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl p-3 text-xs z-30 cursor-pointer"
        >
          <span className="flex items-center gap-1.5 text-[0.75rem] text-zinc-400">
            <span className={`w-1.5 h-1.5 rounded-full ${KIND_DOT[popup.kind] ?? "bg-indigo-400"}`} />
            New alert · {popup.kind}
          </span>
          <span className="block mt-1 text-zinc-100 font-medium">{popup.title}</span>
          <span className="block text-zinc-400">{popup.detail}</span>
        </button>
      )}

      {panelOpen && (
        <div className="absolute bottom-full left-0 mb-2 w-96 max-h-[70vh] flex flex-col rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl z-30 text-xs">
          <div className="px-3 py-2 border-b border-zinc-800 flex items-center justify-between">
            <span className="font-semibold text-zinc-200">Notifications</span>
            <span className="text-zinc-500">{count} open</span>
          </div>

          <div className="overflow-y-auto">
            {groups.length === 0 && (
              <div className="px-3 py-6 text-center text-zinc-500">Nothing needs attention right now.</div>
            )}
            {groups.map((g) => (
              <div key={g.kind} className="border-b border-zinc-800/70 last:border-b-0">
                <div className="px-3 pt-2 pb-1 flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-semibold text-zinc-300">
                    <span className={`w-1.5 h-1.5 rounded-full ${KIND_DOT[g.kind] ?? "bg-indigo-400"}`} />
                    {g.kind} ({g.alerts.length})
                  </span>
                  {g.alerts.length > 1 && (
                    <button
                      type="button"
                      onClick={() => void dismiss(g.alerts)}
                      className="text-[0.75rem] text-zinc-500 hover:text-zinc-200 cursor-pointer"
                    >
                      Dismiss all
                    </button>
                  )}
                </div>
                {g.alerts.map((a) => (
                  <div key={a.key} className="group flex items-start gap-2 px-3 py-1.5 hover:bg-zinc-800/50">
                    <button type="button" onClick={() => openItem(a)} className="flex-1 min-w-0 text-left cursor-pointer">
                      <span className="block text-zinc-100">{a.title}</span>
                      <span className="block text-zinc-500 truncate">{a.detail}</span>
                    </button>
                    <button
                      type="button"
                      title="Dismiss. It comes back if it gets worse."
                      aria-label={`Dismiss ${a.title}`}
                      onClick={() => void dismiss([a])}
                      className="p-1 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ))}

            <div className="border-t border-zinc-800">
              <button
                type="button"
                onClick={() => setShowRecent((r) => !r)}
                className="w-full px-3 py-2 text-left text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                {showRecent ? "Hide" : "Show"} recent ({recent.length}, last {db.settings.alertRecentDays} days)
              </button>
              {showRecent &&
                recent.map((r) => (
                  <div key={`${r.how}:${r.key}:${r.at}`} className="px-3 py-1.5 text-zinc-400">
                    <span className="flex items-center gap-1.5 text-zinc-300">
                      {r.how === "Handled" ? <Check className="w-3 h-3 text-emerald-400" /> : <X className="w-3 h-3" />}
                      {r.title}
                    </span>
                    <span className="block text-zinc-500 pl-[1.125rem]">
                      {r.how} by {userName(db, r.userId)} · {r.at.slice(0, 16)}
                    </span>
                  </div>
                ))}
              {showRecent && recent.length === 0 && <div className="px-3 pb-2 text-zinc-500">Nothing yet.</div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
