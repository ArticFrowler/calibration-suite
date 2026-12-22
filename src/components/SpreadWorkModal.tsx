import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { AlertTriangle, CalendarRange, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { useAssetViews, useDb, useFormatDate, useToday } from "../data/hooks";
import * as api from "../data/api";
import { withToast } from "../utils/notify";
import { addDays, formatMinutes, planCandidates, planOptions, PlanItem, spreadAcross } from "../utils/planning";

/**
 * Spreads unplanned work across the days picked on the calendar, balancing bench time and keeping
 * the same sheet's items together, then makes one work order over the days (or one per day).
 */
export function SpreadWorkModal({ days, onClose, onDone }: { days: string[]; onClose: () => void; onDone: () => void }) {
  const db = useDb();
  const all = useAssetViews();
  const today = useToday();
  const fd = useFormatDate();
  const o = planOptions(db.settings, today, db.calendarEvents);
  const sorted = [...days].sort();
  const last = sorted[sorted.length - 1];
  const [scope, setScope] = useState<"by-last" | "weeks">("by-last");
  const [weeks, setWeeks] = useState(o.weeks);
  const [includeOff, setIncludeOff] = useState(false);
  // One work order running over the days (the usual), or a separate one for each day.
  const [single, setSingle] = useState(true);
  // Everything unplanned that's due by the end of the window, done in house.
  const pool = useMemo(() => {
    const end = scope === "by-last" ? last : addDays(today, weeks * 7);
    const weeksNeeded = Math.max(0, Math.ceil((Date.parse(end) - Date.parse(today)) / (7 * 864e5)));
    return planCandidates(db, all, { ...o, weeks: weeksNeeded }).filter((i) => !i.external && (!i.dueDate || i.dueDate <= end || i.overdue));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, all, scope, weeks, last, today]);
  const types = useMemo(() => [...new Map(pool.map((i) => [i.typeKey, i.typeLabel])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [pool]);
  const [offTypes, setOffTypes] = useState<Set<string>>(new Set());
  const [offItems, setOffItems] = useState<Set<string>>(new Set());
  const items = pool.filter((i) => !offTypes.has(i.typeKey) && !offItems.has(i.assetId));
  const result = useMemo(() => spreadAcross(items, sorted, o, { includeNonWorkDays: includeOff }), [items, sorted, o, includeOff]);
  const [busy, whileBusy] = useBusy();
  const withItems = result.days.filter((d) => d.items.length);
  const maxMin = Math.max(o.dayMinutes, ...result.days.map((d) => d.minutes), 1);

  const create = () =>
    whileBusy(async () => {
      if (busy || !withItems.length) return;
      if (single) {
        const lineDates = Object.fromEntries(withItems.flatMap((d) => d.items.map((i) => [i.assetId, d.date] as const)));
        await withToast(
          api.createWorkOrder({ plannedDate: withItems[0].date, assetIds: withItems.flatMap((d) => d.items.map((i) => i.assetId)), lineDates }),
          withItems.length > 1 ? `One work order made over ${withItems.length} days` : "Work order made"
        );
      } else
        await withToast(
          (async () => {
            for (const d of withItems) await api.createWorkOrder({ plannedDate: d.date, assetIds: d.items.map((i) => i.assetId) });
          })(),
          `${withItems.length} work order${withItems.length === 1 ? "" : "s"} made`
        );
      onDone();
    });

  const typeCount = (k: string) => pool.filter((i) => i.typeKey === k).length;

  return (
    <Modal open onRequestClose={onClose} size="full" labelledBy="spread-title">
      <div className="px-6 py-3 border-b border-zinc-800 flex items-center gap-3 text-xs">
        <CalendarRange className="w-5 h-5 text-indigo-400" />
        <div className="flex-1">
          <h2 id="spread-title" className="text-sm font-semibold text-zinc-100">
            Spread work across {sorted.length} picked day{sorted.length === 1 ? "" : "s"}
          </h2>
          <p className="text-zinc-500">
            Balances bench time per day ({o.dayMinutes ? `${formatMinutes(o.dayMinutes)} a day` : "no daily time limit"}, up to {o.dayLimit} items), keeps the same sheet's items together, and keeps each item on or before its due date where it can.
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-4 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <span className="text-zinc-400">Work to spread:</span>
          <label className="flex items-center gap-1.5 text-zinc-200 cursor-pointer">
            <input type="radio" name="scope" checked={scope === "by-last"} onChange={() => setScope("by-last")} className="accent-indigo-500" /> Overdue and due by {fd(last)}
          </label>
          <label className="flex items-center gap-1.5 text-zinc-200 cursor-pointer">
            <input type="radio" name="scope" checked={scope === "weeks"} onChange={() => setScope("weeks")} className="accent-indigo-500" /> Due in the next
            <input aria-label="Weeks" inputMode="numeric" value={weeks} onChange={(e) => setWeeks(Math.max(1, Math.min(26, Number(e.target.value) || 1)))} className="w-12 h-7 px-1.5 rounded bg-zinc-950 border border-zinc-800 text-right font-mono" /> weeks
          </label>
          <label className="flex items-center gap-1.5 text-zinc-400 cursor-pointer" title="One work order shows as a single bar on the calendar; its items stay grouped by day and can be moved between days.">
            <input type="checkbox" checked={single} onChange={(e) => setSingle(e.target.checked)} className="accent-indigo-500" /> One work order over all the days
          </label>
          <label className="flex items-center gap-1.5 text-zinc-400 cursor-pointer">
            <input type="checkbox" checked={includeOff} onChange={(e) => setIncludeOff(e.target.checked)} className="accent-indigo-500" /> Use picked days off and weekends too
          </label>
        </div>
        {types.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-zinc-400">Gauge types:</span>
            {types.map(([k, label]) => {
              const on = !offTypes.has(k);
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setOffTypes((s) => { const n = new Set(s); if (on) n.add(k); else n.delete(k); return n; })}
                  className={`px-2 py-1 rounded-md border cursor-pointer ${on ? "border-indigo-500/50 bg-indigo-500/10 text-indigo-200" : "border-zinc-700 text-zinc-500 line-through"}`}
                >
                  {label} ({typeCount(k)})
                </button>
              );
            })}
          </div>
        )}
        {result.skipped.length > 0 && (
          <p className="text-amber-300">
            Left out {result.skipped.length} picked day{result.skipped.length === 1 ? "" : "s"} that {result.skipped.length === 1 ? "is a day off or not a work day" : "are days off or not work days"}: {result.skipped.map((d) => fd(d)).join(", ")}.
          </p>
        )}
        {items.some((i) => !i.minutes) && <p className="text-zinc-500">Items whose sheet has no time per unit count as {formatMinutes(result.assumedMinutes)} each. Set it on the sheet for better balancing.</p>}

        {result.days.length === 0 ? (
          <p className="p-6 text-center text-zinc-500">None of the picked days are work days.</p>
        ) : items.length === 0 ? (
          <p className="p-6 text-center text-zinc-500">Nothing unplanned is due in that window.</p>
        ) : (
          <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${Math.min(result.days.length, 5)}, minmax(14rem, 1fr))` }}>
            {result.days.map((d) => (
              <section key={d.date} className={`rounded-xl border ${d.over ? "border-amber-500/50" : "border-zinc-800"} bg-zinc-900/40 overflow-hidden`} aria-label={d.date}>
                <div className="px-3 py-2 bg-zinc-900/80 border-b border-zinc-800 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-zinc-100">{new Date(d.date + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span>
                    <span className={d.over ? "text-amber-300" : "text-zinc-400"}>
                      {d.items.length} item{d.items.length === 1 ? "" : "s"} · {formatMinutes(d.minutes)}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden" title={o.dayMinutes ? `${formatMinutes(d.minutes)} of ${formatMinutes(o.dayMinutes)}` : undefined}>
                    <div className={`h-full ${d.over ? "bg-amber-400" : "bg-indigo-400"}`} style={{ width: `${Math.min(100, (d.minutes / maxMin) * 100)}%` }} />
                  </div>
                  {d.over && (
                    <span className="flex items-center gap-1 text-amber-300">
                      <AlertTriangle className="w-3 h-3" /> Over the day's bench time or item limit
                    </span>
                  )}
                </div>
                <ul className="p-2 space-y-1 max-h-[46vh] overflow-y-auto">
                  {groupBySheet(d.items).map(([label, list]) => (
                    <li key={label} className="space-y-0.5">
                      <span className="block px-1 text-[0.75rem] text-zinc-500">{label}</span>
                      {list.map((i) => (
                        <div key={i.assetId} className="flex items-center gap-1.5 px-1.5 py-1 rounded-md hover:bg-zinc-800/50">
                          <span className="font-mono text-indigo-300">{i.assetId}</span>
                          <span className="flex-1 truncate text-zinc-300">{i.name}</span>
                          <span className={`font-mono ${d.late.includes(i.assetId) ? "text-rose-300" : i.overdue ? "text-rose-300" : "text-zinc-500"}`} title={d.late.includes(i.assetId) ? "Lands after its due date" : undefined}>
                            {i.overdue ? "overdue" : fd(i.dueDate)}
                          </span>
                          <button type="button" aria-label={`Leave ${i.assetId} out`} onClick={() => setOffItems((s) => new Set(s).add(i.assetId))} className="p-0.5 text-zinc-600 hover:text-rose-300 cursor-pointer">
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </li>
                  ))}
                  {d.items.length === 0 && <li className="px-2 py-3 text-center text-zinc-600">Nothing here</li>}
                </ul>
              </section>
            ))}
          </div>
        )}
        {offItems.size > 0 && (
          <button type="button" onClick={() => setOffItems(new Set())} className="text-indigo-300 hover:underline cursor-pointer">
            Put back the {offItems.size} item{offItems.size === 1 ? "" : "s"} left out
          </button>
        )}
      </div>

      <div className="px-6 py-3 border-t border-zinc-800 flex items-center justify-between gap-2 text-xs">
        <span className="text-zinc-400">
          {items.length} item{items.length === 1 ? "" : "s"} · {formatMinutes(items.reduce((n, i) => n + (i.minutes ?? result.assumedMinutes), 0))} of bench time
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Cancel
          </button>
          <button type="button" disabled={busy || !withItems.length} onClick={() => void create()} className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer">
            {single ? (withItems.length > 1 ? `Make one work order over ${withItems.length} days` : "Make the work order") : `Make ${withItems.length} work order${withItems.length === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function groupBySheet(items: PlanItem[]): [string, PlanItem[]][] {
  const m = new Map<string, PlanItem[]>();
  for (const i of items) m.set(i.templateLabel, [...(m.get(i.templateLabel) ?? []), i]);
  return [...m.entries()];
}
