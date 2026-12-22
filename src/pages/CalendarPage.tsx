import { useEffect, useMemo, useState } from "react";
import { CalendarOff, CalendarPlus, CalendarRange, ChevronLeft, ChevronRight, ClipboardList, FileUp, Plus, Sparkles, TriangleAlert } from "lucide-react";
import { AssetView, CalendarEvent, CalStatus, WorkOrder } from "../types/metrology";
import { CalendarEventModal } from "../components/CalendarEventModal";
import { parseEventsFile } from "../utils/icsImport";
import { can } from "../data/permissions";
import { notify } from "../utils/notify";
import { useAssetViews, useDb, useToday, useFormatDate } from "../data/hooks";
import * as api from "../data/api";
import { withToast } from "../utils/notify";
import { StatusBadge } from "../components/StatusBadge";
import { SpreadWorkModal } from "../components/SpreadWorkModal";
import { WO_STATUS_TONE, addDays, dayOfWeek, formatMinutes, isMultiDay, isWorkDay, lineDate, linesOn, needsPlanning, planOptions, plannedAssets, toPlanItem, woCovers, woDays, woEnd, workOrderStatus } from "../utils/planning";

interface Props {
  onOpenAsset: (assetId: string) => void;
  onOpenWorkOrder: (id: string) => void;
  onNewWorkOrder: (date: string, assetIds: string[]) => void;
  onSuggestPlan: () => void;
}

type View = "month" | "week" | "orders";

const BAR_H = 22;
const WEEK_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Sunday on or before a date: weeks run Sunday to Saturday, work days between the weekends. */
function weekStart(date: string): string {
  return addDays(date, -dayOfWeek(date));
}

function monthTitle(date: string) {
  return new Date(date + "T12:00:00").toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function longDay(date: string) {
  return new Date(date + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

/**
 * Calendar (H4): when things come due, planned work orders on their days, and overdue items in a
 * strip across the top. Month and week views; a day opens its list with "Plan this day".
 */
export function CalendarPage({ onOpenAsset, onOpenWorkOrder, onNewWorkOrder, onSuggestPlan }: Props) {
  const db = useDb();
  const fd = useFormatDate();
  const today = useToday();
  const all = useAssetViews();
  const o = planOptions(db.settings, today, db.calendarEvents);
  const canEvents = can(db, "settings") || can(db, "workorders");
  const [editing, setEditing] = useState<{ event?: CalendarEvent; date: string } | null>(null);
  const events = db.calendarEvents.filter((e) => e.active !== false);
  const eventsOn = (d: string) => events.filter((e) => e.start <= d && (e.end ?? e.start) >= d);
  const importFile = async (file: File) => {
    try {
      const found = parseEventsFile(file.name, await file.text());
      if (!found.length) return notify.error("No events found in that file. Use an .ics calendar file, or a CSV with Title and Start columns.");
      const r = await api.importCalendarEvents(found, file.name);
      notify.success(`Calendar: ${r.added} added, ${r.updated} updated${r.same ? `, ${r.same} already here` : ""}`);
    } catch (e) {
      notify.error(e instanceof Error ? e.message : String(e));
    }
  };
  const [view, setView] = useState<View>("month");
  const [anchor, setAnchor] = useState(today);
  const [selected, setSelected] = useState<string | null>(today);
  const [dept, setDept] = useState("");
  const [type, setType] = useState("");
  const [loc, setLoc] = useState("");
  const [provider, setProvider] = useState<"" | "Internal" | "External">("");
  const [woStatus, setWoStatus] = useState<"open" | "all">("open");
  // Several days picked at once: drag across them, Shift-click for a range, Ctrl/⌘-click to add one.
  const [picked, setPicked] = useState<string[]>([]);
  const [dragFrom, setDragFrom] = useState<string | null>(null);
  const [spreading, setSpreading] = useState(false);
  const rangeOf = (a: string, b: string) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const out: string[] = [];
    for (let d = lo; d <= hi && out.length < 400; d = addDays(d, 1)) out.push(d);
    return out;
  };
  useEffect(() => {
    const up = () => setDragFrom(null);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const planned = useMemo(() => plannedAssets(db), [db]);
  // Estimated bench time left on a work order (open lines, from each sheet's time per unit).
  const woMinutes = (w: WorkOrder, day?: string) =>
    w.lines
      .filter((l) => !l.recordId && !l.skippedReason && (!day || lineDate(w, l) === day))
      .reduce((n, l) => {
        const a = all.find((x) => x.id === l.assetId);
        return n + (a ? toPlanItem(db, a, today).minutes ?? 0 : 0);
      }, 0);
  const assets = useMemo(
    () =>
      all
        .filter(needsPlanning)
        .filter((a) => (!dept || a.department === dept) && (!type || a.typeId === type) && (!loc || a.location.startsWith(loc)) && (!provider || a.calibrationProvider === provider)),
    [all, dept, type, loc, provider]
  );
  const overdue = assets.filter((a) => a.status === "Overdue" || (a.dueDate && a.dueDate < today));
  const dueOn = useMemo(() => {
    const m = new Map<string, AssetView[]>();
    for (const a of assets) if (a.dueDate) m.set(a.dueDate, [...(m.get(a.dueDate) ?? []), a]);
    return m;
  }, [assets]);
  const shownWos = useMemo(() => db.workOrders.filter((w) => w.active && (woStatus === "all" || w.status !== "Cancelled")), [db.workOrders, woStatus]);
  // One-day work orders sit in their day; ones over several days are drawn as one bar across them.
  const wosOn = useMemo(() => {
    const m = new Map<string, WorkOrder[]>();
    for (const w of shownWos) if (!isMultiDay(w)) m.set(w.plannedDate, [...(m.get(w.plannedDate) ?? []), w]);
    return m;
  }, [shownWos]);
  const multiWos = useMemo(() => shownWos.filter(isMultiDay).sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || woEnd(b).localeCompare(woEnd(a))), [shownWos]);
  /** Every work order with work on a day: one-day ones and multi-day ones covering it. */
  const allOn = (d: string) => [...(wosOn.get(d) ?? []), ...multiWos.filter((w) => woCovers(w, d))];

  const departments = [...new Set(all.map((a) => a.department).filter(Boolean))].sort();
  const roots = db.locations.filter((l) => l.active && !l.parentId).map((l) => l.name);

  // Days shown.
  const first = view === "month" ? weekStart(anchor.slice(0, 8) + "01") : weekStart(anchor);
  const count = view === "month" ? 42 : 7;
  const days = Array.from({ length: count }, (_, i) => addDays(first, i));
  const month = anchor.slice(0, 7);
  const weeks = Array.from({ length: count / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  /** Multi-day work orders in a week, each with the columns it covers and a lane so bars don't overlap. */
  const weekLanes = (week: string[]) => {
    const out: { w: WorkOrder; from: number; to: number; lane: number; cutStart: boolean; cutEnd: boolean }[] = [];
    const ends: number[] = [];
    for (const w of multiWos) {
      if (woEnd(w) < week[0] || w.plannedDate > week[6]) continue;
      const from = Math.max(0, week.indexOf(w.plannedDate) < 0 ? 0 : week.indexOf(w.plannedDate));
      const to = woEnd(w) > week[6] ? 6 : week.indexOf(woEnd(w));
      let lane = ends.findIndex((e) => e < from);
      if (lane < 0) lane = ends.length;
      ends[lane] = to;
      out.push({ w, from, to, lane, cutStart: w.plannedDate < week[0], cutEnd: woEnd(w) > week[6] });
    }
    return out;
  };

  const step = (dir: -1 | 1) => {
    if (view === "month") {
      const [y, m] = anchor.split("-").map(Number);
      const d = new Date(y, m - 1 + dir, 1);
      setAnchor(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`);
    } else setAnchor(addDays(anchor, dir * 7));
  };

  const tone = (list: AssetView[]) => {
    if (list.some((a) => a.status === "Overdue" || (a.dueDate ?? "") < today)) return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    if (list.some((a) => (["Due Soon", "Out of Tolerance", "Needs Review"] as CalStatus[]).includes(a.status))) return "bg-amber-500/15 text-amber-300 border-amber-500/30";
    return "bg-zinc-800/80 text-zinc-300 border-zinc-700";
  };

  const sel = selected ?? today;
  const multi = picked.length > 1;
  const pickedSorted = [...picked].sort();
  const pickedOff = pickedSorted.filter((d) => db.settings.unavailableDays.includes(d));
  const pickedWork = pickedSorted.filter((d) => isWorkDay(d, o));
  const setDaysOff = (off: boolean) =>
    withToast(
      api.saveSettings({
        unavailableDays: off
          ? [...new Set([...db.settings.unavailableDays, ...pickedSorted])].sort()
          : db.settings.unavailableDays.filter((d) => !pickedSorted.includes(d)),
      }),
      off ? `${pickedSorted.length} days marked as days off` : `${pickedOff.length} days are work days again`
    ).catch(() => {});
  // Load already on the picked days, for the summary.
  const seenWo = new Set<string>();
  const pickedLoad = pickedSorted.reduce(
    (acc, d) => {
      for (const w of allOn(d)) if (!w.contractorId && w.status !== "Cancelled") {
        if (!seenWo.has(w.id)) acc.wos += 1;
        seenWo.add(w.id);
        acc.minutes += woMinutes(w, d);
      }
      acc.due += (dueOn.get(d) ?? []).length;
      return acc;
    },
    { wos: 0, minutes: 0, due: 0 }
  );
  const selDue = dueOn.get(sel) ?? [];
  const selWos = allOn(sel);
  const selUnplanned = selDue.filter((a) => !planned.has(a.id) && a.calibrationProvider !== "External");
  const off = db.settings.unavailableDays.includes(sel);

  const toggleOff = () =>
    withToast(
      api.saveSettings({
        unavailableDays: off ? db.settings.unavailableDays.filter((d) => d !== sel) : [...db.settings.unavailableDays, sel].sort(),
      }),
      off ? `${sel} is a work day again` : `${sel} marked as a day off`
    ).catch(() => {});

  return (
    <div className="space-y-4 text-xs">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg bg-zinc-900/60 border border-zinc-800 p-0.5">
          {(
            [
              ["month", "Month"],
              ["week", "Week"],
              ["orders", "Work orders"],
            ] as [View, string][]
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              className={`px-3 py-1.5 rounded-md cursor-pointer ${view === v ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {view !== "orders" && (
          <>
            <button type="button" aria-label="Previous" onClick={() => step(-1)} className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button type="button" onClick={() => { setAnchor(today); setSelected(today); }} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
              Today
            </button>
            <button type="button" aria-label="Next" onClick={() => step(1)} className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
              <ChevronRight className="w-4 h-4" />
            </button>
            <h2 className="text-base font-semibold text-zinc-100 ml-1">
              {view === "month" ? monthTitle(anchor) : `Week of ${new Date(first + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`}
            </h2>
          </>
        )}
        <span className="flex-1" />
        {canEvents && (
          <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer" title="Bring in shutdowns, holidays and events from your company calendar: an .ics file (Outlook, Google Calendar) or a CSV with Title, Start, End and Closed columns">
            <FileUp className="w-3.5 h-3.5" /> Import calendar
            <input
              type="file"
              accept=".ics,.csv,text/calendar,text/csv"
              className="hidden"
              aria-label="Import calendar file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void importFile(f);
              }}
            />
          </label>
        )}
        <button type="button" onClick={() => onNewWorkOrder(sel < today ? today : sel, [])} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
          <Plus className="w-3.5 h-3.5" /> New work order
        </button>
        <button type="button" onClick={onSuggestPlan} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer">
          <Sparkles className="w-3.5 h-3.5" /> Suggest a plan
        </button>
      </div>
      {view !== "orders" && <p className="text-zinc-500 -mt-2">Tip: drag across days, Shift-click for a range or Ctrl/⌘-click to pick several, then mark them off or spread work across them.</p>}

      {/* Filters */}
      {view !== "orders" && (
        <div className="flex flex-wrap items-center gap-2">
          {[
            { label: "Department", value: dept, set: setDept, options: departments.map((d) => [d, d]) },
            { label: "Discipline", value: type, set: setType, options: db.taxonomy.map((t) => [t.id, t.name]) },
            { label: "Location", value: loc, set: setLoc, options: roots.map((r) => [r, r]) },
            { label: "Calibrated", value: provider, set: (v: string) => setProvider(v as "" | "Internal" | "External"), options: [["Internal", "In house"], ["External", "By a contractor"]] },
          ].map((f) => (
            <select
              key={f.label}
              aria-label={f.label}
              value={f.value}
              onChange={(e) => f.set(e.target.value)}
              className={`h-8 px-2.5 rounded-lg bg-zinc-900 border text-zinc-200 ${f.value ? "border-indigo-500/60" : "border-zinc-800"}`}
            >
              <option value="">{f.label}: all</option>
              {f.options.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          ))}
          {(dept || type || loc || provider) && (
            <button type="button" onClick={() => { setDept(""); setType(""); setLoc(""); setProvider(""); }} className="text-zinc-400 hover:text-zinc-200 cursor-pointer">
              Clear filters
            </button>
          )}
        </div>
      )}

      {/* Overdue strip */}
      {view !== "orders" && overdue.length > 0 && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 overflow-x-auto">
          <TriangleAlert className="w-4 h-4 text-rose-400 shrink-0" />
          <span className="font-semibold text-rose-300 shrink-0">{overdue.length} overdue</span>
          {overdue.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onOpenAsset(a.id)}
              title={`${a.name} · due ${a.dueDate ?? "never set"}${planned.get(a.id) ? ` · planned ${planned.get(a.id)!.date}` : ""}`}
              className="shrink-0 px-2 py-0.5 rounded-md bg-rose-500/15 hover:bg-rose-500/25 font-mono text-rose-200 cursor-pointer"
            >
              {a.id}
              {planned.get(a.id) && " ✓"}
            </button>
          ))}
          {overdue.some((a) => !planned.has(a.id) && a.calibrationProvider !== "External") && (
            <button
              type="button"
              onClick={() => {
                let d = today;
                while (!isWorkDay(d, o)) d = addDays(d, 1);
                onNewWorkOrder(d, overdue.filter((a) => !planned.has(a.id) && a.calibrationProvider !== "External").map((a) => a.id));
              }}
              className="ml-auto shrink-0 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
            >
              Plan the unplanned ones
            </button>
          )}
        </div>
      )}

      {view === "orders" ? (
        <WorkOrderList db={db} status={woStatus} setStatus={setWoStatus} onOpen={onOpenWorkOrder} />
      ) : (
        <div className="grid grid-cols-1 2xl:grid-cols-[minmax(0,1fr)_26rem] xl:grid-cols-[minmax(0,1fr)_22rem] gap-4">
          {/* Grid */}
          <div className="rounded-xl border border-zinc-800 overflow-hidden bg-zinc-900/30">
            <div className="grid grid-cols-7 border-b border-zinc-800 bg-zinc-900/70">
              {WEEK_LABELS.map((l) => (
                <div key={l} className="px-2 py-2 text-center font-medium text-zinc-400">
                  {l}
                </div>
              ))}
            </div>
            {weeks.map((week) => {
              const lanes = weekLanes(week);
              const laneCount = lanes.reduce((n, x) => Math.max(n, x.lane + 1), 0);
              return (
                <div key={week[0]} className={`relative grid grid-cols-7 ${view === "month" ? "min-h-[6.5rem]" : "min-h-[26rem]"}`}>
                  {week.map((d) => {
                const due = dueOn.get(d) ?? [];
                const wos = wosOn.get(d) ?? [];
                const inMonth = view === "week" || d.startsWith(month);
                const work = isWorkDay(d, o);
                const isSel = d === sel;
                const inPick = multi && picked.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={inPick}
                    onMouseDown={(e) => {
                      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return;
                      setDragFrom(d);
                    }}
                    onMouseEnter={() => {
                      if (dragFrom && dragFrom !== d) setPicked(rangeOf(dragFrom, d));
                    }}
                    onClick={(e) => {
                      if (e.shiftKey && selected) setPicked(rangeOf(selected, d));
                      else if (e.ctrlKey || e.metaKey) setPicked((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...(p.length ? p : selected ? [selected] : []), d]));
                      else if (!(dragFrom && picked.length > 1 && picked.includes(d) && dragFrom !== d)) {
                        setSelected(d);
                        setPicked([]);
                      }
                    }}
                    className={`relative text-left p-1.5 border-r border-b border-zinc-800/70 flex flex-col gap-1 cursor-pointer transition-colors select-none ${
                      inPick ? "bg-sky-500/15 ring-1 ring-inset ring-sky-400/70" : isSel ? "bg-indigo-500/10 ring-1 ring-inset ring-indigo-500/60" : "hover:bg-zinc-800/40"
                    } ${!work ? "bg-zinc-950/60" : ""} ${inMonth ? "" : "opacity-40"}`}
                  >
                    <span className="flex items-center justify-between">
                      <span
                        className={`w-6 h-6 flex items-center justify-center rounded-full font-medium ${
                          d === today ? "bg-indigo-600 text-white" : work ? "text-zinc-200" : "text-zinc-500"
                        }`}
                      >
                        {Number(d.slice(8))}
                      </span>
                      {o.unavailableDays.includes(d) && <span className="text-[0.75rem] text-zinc-500">{eventsOn(d).some((e) => e.closed) ? "Closed" : "Off"}</span>}
                    </span>
                    {eventsOn(d).map((e) => (
                      <span key={e.id} title={e.note ?? e.title} className={`px-1.5 py-0.5 rounded-md text-[0.75rem] truncate ${e.closed ? "bg-zinc-700/60 text-zinc-300" : "bg-violet-500/15 text-violet-200"}`}>
                        {e.title}
                      </span>
                    ))}
                    {laneCount > 0 && <span aria-hidden style={{ height: laneCount * BAR_H }} className="shrink-0" />}
                    {due.length > 0 && (
                      <span className={`px-1.5 py-0.5 rounded-md border text-[0.75rem] ${tone(due)}`}>
                        {due.length} due
                      </span>
                    )}
                    {view === "week" &&
                      due.map((a) => (
                        <span key={a.id} className="text-[0.75rem] text-zinc-400 truncate">
                          <span className="font-mono text-zinc-300">{a.id}</span> {a.subtypeName}
                        </span>
                      ))}
                    {wos.map((w) => {
                      const st = workOrderStatus(db, w);
                      return (
                        <span
                          key={w.id}
                          role="link"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenWorkOrder(w.id);
                          }}
                          className={`px-1.5 py-0.5 rounded-md border text-[0.75rem] truncate hover:brightness-125 ${WO_STATUS_TONE[st]}`}
                          title={`${w.number} · ${st} · ${w.lines.length} items${woMinutes(w) ? ` · about ${formatMinutes(woMinutes(w))} left` : ""}`}
                        >
                          {w.contractorId ? "Ship" : "WO"} {w.number.slice(-4)} · {w.lines.length}
                          {!w.contractorId && woMinutes(w) > 0 && ` · ${formatMinutes(woMinutes(w))}`}
                        </span>
                      );
                    })}
                  </button>
                );
              })}
                  {lanes.map(({ w, from, to, lane, cutStart, cutEnd }) => {
                    const st = workOrderStatus(db, w);
                    const span = week.slice(from, to + 1);
                    return (
                      <button
                        key={w.id}
                        type="button"
                        aria-label={`${w.number}, ${woDays(w).length} days`}
                        onClick={() => onOpenWorkOrder(w.id)}
                        title={`${w.number} · ${st} · ${fd(w.plannedDate)} to ${fd(woEnd(w))} · ${w.lines.length} items${woMinutes(w) ? ` · about ${formatMinutes(woMinutes(w))} left` : ""}`}
                        style={{ top: 34 + lane * BAR_H, left: `calc(${(from / 7) * 100}% + 4px)`, width: `calc(${((to - from + 1) / 7) * 100}% - 8px)`, height: BAR_H - 4 }}
                        className={`absolute z-10 flex items-stretch border text-[0.75rem] overflow-hidden hover:brightness-125 cursor-pointer ${WO_STATUS_TONE[st]} ${cutStart ? "rounded-l-none border-l-0" : "rounded-l-md"} ${cutEnd ? "rounded-r-none border-r-0" : "rounded-r-md"}`}
                      >
                        {span.map((d, i) => {
                          const n = linesOn(w, d).length;
                          return (
                            <span key={d} className={`flex-1 min-w-0 flex items-center gap-1 px-1.5 truncate ${i > 0 ? "border-l border-current/20" : ""}`}>
                              {i === 0 && <span className="font-medium shrink-0">WO {w.number.slice(-4)}</span>}
                              <span className={n ? "" : "opacity-50"}>{n ? `${n} item${n === 1 ? "" : "s"}` : "—"}</span>
                            </span>
                          );
                        })}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>

          {multi ? (
            <aside className="rounded-xl border border-sky-500/40 bg-zinc-900/50 h-fit p-4 space-y-3" aria-label="Picked days">
              <h3 className="text-sm font-semibold text-zinc-100">
                {pickedSorted.length} days picked
                <span className="block text-xs font-normal text-zinc-400">
                  {longDay(pickedSorted[0])} – {longDay(pickedSorted[pickedSorted.length - 1])}
                </span>
              </h3>
              <p className="text-zinc-400">
                {pickedWork.length} work day{pickedWork.length === 1 ? "" : "s"}
                {pickedOff.length > 0 && `, ${pickedOff.length} already off`} · {pickedLoad.due} item{pickedLoad.due === 1 ? "" : "s"} due · {pickedLoad.wos} work order{pickedLoad.wos === 1 ? "" : "s"}
                {pickedLoad.minutes > 0 && ` (${formatMinutes(pickedLoad.minutes)})`}
              </p>
              <div className="flex flex-col gap-2">
                <button type="button" onClick={() => setSpreading(true)} disabled={!pickedWork.length} className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer">
                  <CalendarRange className="w-3.5 h-3.5" /> Spread work across these days
                </button>
                <button type="button" onClick={() => void setDaysOff(true)} className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                  <CalendarOff className="w-3.5 h-3.5" /> Mark as days off (holiday, shutdown, leave)
                </button>
                {pickedOff.length > 0 && (
                  <button type="button" onClick={() => void setDaysOff(false)} className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                    Make the {pickedOff.length} day{pickedOff.length === 1 ? "" : "s"} off work days again
                  </button>
                )}
                <button type="button" onClick={() => setPicked([])} className="px-3 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 cursor-pointer">
                  Clear the selection
                </button>
              </div>
              {pickedOff.length > 0 && pickedLoad.wos > 0 && <p className="text-amber-300">Some picked days already have work orders; marking them off doesn't move those.</p>}
            </aside>
          ) : (
          <aside className="rounded-xl border border-zinc-800 bg-zinc-900/50 flex flex-col h-fit">
            <div className="p-4 border-b border-zinc-800 space-y-2">
              <h3 className="text-sm font-semibold text-zinc-100">{longDay(sel)}</h3>
              <div className="flex flex-wrap gap-2">
                {selUnplanned.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onNewWorkOrder(sel < today ? today : sel, selUnplanned.map((a) => a.id))}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                  >
                    <ClipboardList className="w-3.5 h-3.5" /> Plan this day ({selUnplanned.length})
                  </button>
                )}
                <button type="button" onClick={toggleOff} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                  <CalendarOff className="w-3.5 h-3.5" /> {off ? "Make it a work day" : "Mark as a day off"}
                </button>
                {canEvents && (
                  <button type="button" onClick={() => setEditing({ date: sel })} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                    <CalendarPlus className="w-3.5 h-3.5" /> Add event
                  </button>
                )}
              </div>
            </div>
            <div className="p-4 space-y-4">
              {eventsOn(sel).length > 0 && (
                <section className="space-y-2">
                  <h4 className="font-semibold text-zinc-300">On the calendar</h4>
                  {eventsOn(sel).map((e) => (
                    <button
                      key={e.id}
                      type="button"
                      disabled={!canEvents}
                      onClick={() => setEditing({ event: e, date: sel })}
                      className="w-full text-left p-2 rounded-lg bg-zinc-950/60 border border-zinc-800 hover:border-zinc-600 disabled:hover:border-zinc-800 cursor-pointer disabled:cursor-default"
                    >
                      <span className="block text-zinc-100">{e.title}</span>
                      <span className="block text-zinc-500">
                        {e.end ? `${fd(e.start)} – ${fd(e.end)}` : fd(e.start)}
                        {e.closed && " · plant closed"}
                        {e.externalId && " · from the company calendar"}
                      </span>
                      {e.note && <span className="block text-zinc-400 whitespace-pre-wrap">{e.note}</span>}
                    </button>
                  ))}
                </section>
              )}
              <section className="space-y-2">
                <h4 className="font-semibold text-zinc-300">Work orders</h4>
                {selWos.length === 0 ? (
                  <p className="text-zinc-500">None planned.</p>
                ) : (
                  selWos.map((w) => {
                    const st = workOrderStatus(db, w);
                    return (
                      <button key={w.id} type="button" onClick={() => onOpenWorkOrder(w.id)} className="w-full text-left p-2.5 rounded-lg bg-zinc-950/60 border border-zinc-800 hover:border-zinc-600 cursor-pointer">
                        <span className="flex items-center justify-between">
                          <span className="font-mono text-indigo-300">{w.number}</span>
                          <span className={`px-1.5 py-0.5 rounded-md border text-[0.75rem] ${WO_STATUS_TONE[st]}`}>{st}</span>
                        </span>
                        {isMultiDay(w) && (
                          <span className="block text-sky-300 mt-1">
                            Day {woDays(w).indexOf(sel) + 1 || "–"} of {woDays(w).length} ({fd(w.plannedDate)} to {fd(woEnd(w))}) · {linesOn(w, sel).length} item{linesOn(w, sel).length === 1 ? "" : "s"} this day
                            {woMinutes(w, sel) > 0 && `, about ${formatMinutes(woMinutes(w, sel))}`}
                          </span>
                        )}
                        <span className="block text-zinc-400 mt-1">
                          {w.contractorId ? `Send-out to ${db.contractors.find((c) => c.id === w.contractorId)?.name} · ` : ""}
                          {w.lines.filter((l) => l.recordId).length}/{w.lines.length} done
                          {woMinutes(w) > 0 && ` · about ${formatMinutes(woMinutes(w))} left`} · {db.users.find((u) => u.id === w.assigneeUserId)?.name ?? "—"}
                        </span>
                        <span className="block text-zinc-500 font-mono truncate">{(isMultiDay(w) ? linesOn(w, sel) : w.lines).map((l) => l.assetId).join(", ")}</span>
                      </button>
                    );
                  })
                )}
              </section>
              <section className="space-y-2">
                <h4 className="font-semibold text-zinc-300">Due this day ({selDue.length})</h4>
                {selDue.length === 0 ? (
                  <p className="text-zinc-500">Nothing comes due{dept || type || loc || provider ? " with these filters" : ""}.</p>
                ) : (
                  selDue.map((a) => (
                    <div key={a.id} className="flex items-center gap-2">
                      <button type="button" onClick={() => onOpenAsset(a.id)} className="flex-1 min-w-0 text-left cursor-pointer">
                        <span className="font-mono text-indigo-400">{a.id}</span> <span className="text-zinc-200">{a.name}</span>
                        <span className="block text-zinc-500 truncate">
                          {a.subtypeName}
                          {a.calibrationProvider === "External" ? ` · outside cal (${a.contractorName ?? "no contractor"})` : ""}
                          {planned.get(a.id) ? ` · planned ${fd(planned.get(a.id)!.date)}` : " · not planned"}
                        </span>
                      </button>
                      <StatusBadge status={a.status} />
                    </div>
                  ))
                )}
              </section>
            </div>
          </aside>
          )}
        </div>
      )}
      {editing && <CalendarEventModal event={editing.event} date={editing.date} onClose={() => setEditing(null)} />}
      {spreading && (
        <SpreadWorkModal
          days={pickedSorted}
          onClose={() => setSpreading(false)}
          onDone={() => {
            setSpreading(false);
            setPicked([]);
          }}
        />
      )}
    </div>
  );
}

function WorkOrderList({
  db,
  status,
  setStatus,
  onOpen,
}: {
  db: ReturnType<typeof useDb>;
  status: "open" | "all";
  setStatus: (s: "open" | "all") => void;
  onOpen: (id: string) => void;
}) {
  const fd = useFormatDate();
  const list = db.workOrders
    .filter((w) => w.active && (status === "all" || (w.status !== "Done" && w.status !== "Cancelled")))
    .sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || a.number.localeCompare(b.number));
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-zinc-400 cursor-pointer w-fit">
        <input type="checkbox" checked={status === "all"} onChange={(e) => setStatus(e.target.checked ? "all" : "open")} className="accent-indigo-500" />
        Show done and cancelled
      </label>
      {list.length === 0 ? (
        <p className="p-10 rounded-xl bg-zinc-900/40 border border-zinc-800 text-center text-zinc-400">No open work orders. Use "Suggest a plan" or "New work order".</p>
      ) : (
        <div className="rounded-xl border border-zinc-800 overflow-hidden">
          <table className="w-full">
            <thead className="bg-zinc-900/70 text-zinc-400 text-left">
              <tr>
                {["Number", "Day", "Status", "Items", "Done", "Who", "Note"].map((h) => (
                  <th key={h} className="px-4 py-2.5 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {list.map((w) => {
                const st = workOrderStatus(db, w);
                return (
                  <tr key={w.id} onClick={() => onOpen(w.id)} className="hover:bg-zinc-800/40 cursor-pointer">
                    <td className="px-4 py-2.5 font-mono text-indigo-300">{w.number}</td>
                    <td className="px-4 py-2.5 text-zinc-200">
                      {fd(w.plannedDate)}
                      {isMultiDay(w) && <span className="text-zinc-400"> to {fd(woEnd(w))}</span>}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`px-1.5 py-0.5 rounded-md border text-[0.75rem] ${WO_STATUS_TONE[st]}`}>{st}</span>
                    </td>
                    <td className="px-4 py-2.5 text-zinc-400 font-mono truncate max-w-96">
                      {w.contractorId ? `Ship: ` : ""}
                      {w.lines.map((l) => l.assetId).join(", ")}
                    </td>
                    <td className="px-4 py-2.5 text-zinc-300">
                      {w.lines.filter((l) => l.recordId).length}/{w.lines.length}
                    </td>
                    <td className="px-4 py-2.5 text-zinc-300">{db.users.find((u) => u.id === w.assigneeUserId)?.name ?? "—"}</td>
                    <td className="px-4 py-2.5 text-zinc-500 truncate max-w-60">{w.note ?? w.cancelledReason ?? ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
