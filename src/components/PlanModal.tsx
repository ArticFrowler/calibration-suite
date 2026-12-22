import { useMemo, useState } from "react";
import { ArrowLeft, CalendarPlus, Check, GripVertical, Sparkles, Truck, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { useAssetViews, useDb, useToday } from "../data/hooks";
import * as api from "../data/api";
import { notify } from "../utils/notify";
import { Plan, PlanItem, addDays, formatMinutes, isWorkDay, minutesOf, planCandidates, planOptions, standardWarnings, suggestPlans } from "../utils/planning";
import { daysBetween } from "../utils/dates";

interface Props {
  onClose: () => void;
  /** Opens a day in the work order popup (with the day helper); resolves when it's created. */
  onOpenDay: (date: string, assetIds: string[], onCreated: () => void) => void;
  onSendOut: (assetIds: string[], contractorId?: string) => void;
  onOpenSettings: () => void;
}

interface BoardDay {
  key: string;
  date: string;
  assetIds: string[];
}

const WEEKDAY = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

/**
 * "Suggest a plan" (H4 steps 4-7): two or three alternative plans side by side; pick one as a
 * starting point, then move items between days, change days, add or drop days. Each day opens in
 * the work order popup with its day helper, or all days can be made into work orders at once.
 * Nothing is saved until a work order is created.
 */
export function PlanModal({ onClose, onOpenDay, onSendOut, onOpenSettings }: Props) {
  const db = useDb();
  const today = useToday();
  const assets = useAssetViews();
  const [weeks, setWeeks] = useState(db.settings.planWeeksAhead);
  const o = { ...planOptions(db.settings, today, db.calendarEvents), weeks };
  const items = useMemo(() => planCandidates(db, assets, o), [db, assets, weeks, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const plans = useMemo(() => suggestPlans(items, o), [items]); // eslint-disable-line react-hooks/exhaustive-deps
  const byId = useMemo(() => new Map(items.map((i) => [i.assetId, i])), [items]);

  const [board, setBoard] = useState<BoardDay[] | null>(null);
  const [planName, setPlanName] = useState("");
  const [unplaced, setUnplaced] = useState<string[]>([]);
  const [shipments, setShipments] = useState<Plan["shipments"]>([]);
  const [dragging, setDragging] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  const usePlan = (p: Plan) => {
    setBoard(p.days.map((d, i) => ({ key: `d${i}`, date: d.date, assetIds: d.groups.flatMap((g) => g.assetIds) })));
    setShipments(p.shipments);
    setUnplaced([]);
    setPlanName(p.name);
  };

  const moveTo = (ids: string[], dayKey: string | null) => {
    setBoard((b) => b && b.map((d) => ({ ...d, assetIds: d.key === dayKey ? [...d.assetIds.filter((x) => !ids.includes(x)), ...ids] : d.assetIds.filter((x) => !ids.includes(x)) })));
    setUnplaced((u) => (dayKey === null ? [...u.filter((x) => !ids.includes(x)), ...ids] : u.filter((x) => !ids.includes(x))));
  };

  const createDay = async (d: BoardDay) => {
    await api.createWorkOrder({ plannedDate: d.date, assetIds: d.assetIds });
    setBoard((b) => b && b.filter((x) => x.key !== d.key));
  };

  const createAll = async () => {
    if (!board) return;
    setBusy(true);
    let made = 0;
    for (const d of board.filter((x) => x.assetIds.length)) {
      try {
        await createDay(d);
        made++;
      } catch (e) {
        notify.error(e);
        break;
      }
    }
    setBusy(false);
    if (made) notify.success(`${made} work order${made === 1 ? "" : "s"} created`);
  };

  const groupsOf = (ids: string[]) => {
    const m = new Map<string, PlanItem[]>();
    for (const id of ids) {
      const it = byId.get(id);
      if (!it) continue;
      m.set(it.typeLabel, [...(m.get(it.typeLabel) ?? []), it]);
    }
    return [...m.entries()];
  };

  const itemChip = (id: string) => {
    const it = byId.get(id);
    if (!it) return null;
    return (
      <div
        key={id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", id);
          setDragging([id]);
        }}
        onDragEnd={() => setDragging(null)}
        className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-zinc-950/70 border border-zinc-800 hover:border-zinc-600 cursor-grab whitespace-nowrap min-w-0"
        title={`${it.name} · ${it.overdue ? "overdue" : `due ${it.dueDate}`} · ${it.templateLabel}`}
      >
        <GripVertical className="w-3 h-3 text-zinc-600 shrink-0" />
        <span className="font-mono text-indigo-300">{id}</span>
        <span className={`ml-auto ${it.overdue ? "text-rose-400" : "text-zinc-500"}`}>{it.overdue ? "late" : it.dueDate.slice(5)}</span>
      </div>
    );
  };

  return (
    <Modal open onRequestClose={onClose} size="full" labelledBy="plan-title">
      <div className="px-6 py-4 border-b border-zinc-800 flex items-center gap-3 text-xs">
        {board && (
          <button type="button" onClick={() => setBoard(null)} aria-label="Back to the plans" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
            <ArrowLeft className="w-4 h-4" />
          </button>
        )}
        <Sparkles className="w-5 h-5 text-indigo-400" />
        <div className="flex-1">
          <h2 id="plan-title" className="text-base font-semibold text-zinc-100">
            {board ? `Plan: ${planName}` : "Suggest a plan"}
          </h2>
          <p className="text-zinc-500">
            {items.length} item{items.length === 1 ? "" : "s"} due in the next{" "}
            <input
              type="number"
              min={1}
              max={26}
              value={weeks}
              disabled={Boolean(board)}
              onChange={(e) => setWeeks(Math.min(26, Math.max(1, Number(e.target.value) || 1)))}
              className="w-12 h-6 px-1 mx-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-center"
              aria-label="Weeks ahead"
            />{" "}
            weeks or overdue, not already on a work order · up to {o.dayLimit} a day
            {o.dayMinutes ? ` or ${formatMinutes(o.dayMinutes)}` : ""} · at most {o.maxEarlyDays} days early ·{" "}
            <button type="button" onClick={onOpenSettings} className="text-indigo-400 hover:underline cursor-pointer">
              change in Settings
            </button>
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      {!board ? (
        <div className="flex-1 overflow-y-auto p-6 text-xs">
          {items.length === 0 ? (
            <p className="p-10 text-center text-zinc-400">Nothing comes due in that window that isn't already planned.</p>
          ) : (
            <div className={`grid grid-cols-1 gap-4 ${plans.length === 3 ? "lg:grid-cols-3" : "lg:grid-cols-2"}`}>
              {plans.map((p) => {
                const n = p.days.reduce((s, d) => s + d.groups.reduce((t, g) => t + g.assetIds.length, 0), 0);
                const early = p.days.flatMap((d) => d.groups.flatMap((g) => g.assetIds.map((a) => daysBetween(d.date, byId.get(a)!.needBy) ?? 0)));
                const avgEarly = early.length ? early.reduce((s, x) => s + x, 0) / early.length : 0;
                const dayMins = (d: (typeof p.days)[number]) => minutesOf(d.groups.flatMap((g) => g.assetIds.map((a) => byId.get(a)!)));
                return (
                  <section key={p.id} className="rounded-xl bg-zinc-900/50 border border-zinc-800 flex flex-col">
                    <div className="p-4 border-b border-zinc-800 space-y-1">
                      <h3 className="text-sm font-semibold text-zinc-100">{p.name}</h3>
                      <p className="text-zinc-400">{p.description}</p>
                      <p className="text-zinc-300">
                        <b>{p.days.length}</b> days · <b>{n}</b> items · about <b>{avgEarly.toFixed(1)}</b> days early on average
                      </p>
                    </div>
                    <div className="p-4 space-y-2 flex-1">
                      {p.days.map((d) => (
                        <div key={d.date} className="flex gap-3">
                          <span className="w-28 shrink-0 font-medium text-zinc-200">{WEEKDAY(d.date)}</span>
                          <span className="w-20 shrink-0 text-zinc-500">{dayMins(d) ? formatMinutes(dayMins(d)) : ""}</span>
                          <span className="text-zinc-400">
                            {d.groups.map((g) => (
                              <span key={g.label} className="inline-block mr-2">
                                {g.label} <span className="font-mono text-zinc-200">×{g.assetIds.length}</span>
                              </span>
                            ))}
                          </span>
                        </div>
                      ))}
                      {p.shipments.length > 0 && (
                        <div className="pt-2 mt-2 border-t border-zinc-800 space-y-1">
                          {p.shipments.map((s) => (
                            <div key={s.contractorId + s.date} className="flex gap-3 text-sky-300">
                              <span className="w-28 shrink-0">{WEEKDAY(s.date)}</span>
                              <span>
                                Ship {s.assetIds.length} to {s.label}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="p-4 border-t border-zinc-800">
                      <button type="button" onClick={() => usePlan(p)} className="w-full px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer">
                        Start from this plan
                      </button>
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-6 text-xs space-y-4">
          <p className="text-zinc-400">
            Drag items between days, or onto "Not planned" to leave them out. Change a day's date, open a day in the day helper, or make every day a
            work order at once. Nothing is saved until a work order is created.
          </p>
          <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(19rem,1fr))]">
            {board.map((d) => {
              const its = d.assetIds.map((id) => byId.get(id)).filter((x): x is PlanItem => Boolean(x));
              const mins = minutesOf(its);
              const overTime = o.dayMinutes > 0 && mins > o.dayMinutes;
              const over = its.length > o.dayLimit || overTime;
              const late = its.filter((i) => d.date > i.needBy && !i.overdue);
              const early = its.filter((i) => addDays(d.date, o.maxEarlyDays) < i.needBy);
              const warn = standardWarnings(d.date, its, assets);
              return (
                <section
                  key={d.key}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragging) moveTo(dragging, d.key);
                    setDragging(null);
                  }}
                  className={`rounded-xl border flex flex-col ${dragging ? "border-indigo-500/50 bg-indigo-500/5" : "border-zinc-800 bg-zinc-900/50"}`}
                >
                  <div className="p-3 border-b border-zinc-800 flex items-center gap-2">
                    <input
                      type="date"
                      value={d.date}
                      onChange={(e) => e.target.value && setBoard((b) => b && b.map((x) => (x.key === d.key ? { ...x, date: e.target.value } : x)))}
                      className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                      aria-label="Day"
                    />
                    <span className="text-zinc-400">{WEEKDAY(d.date).split(",")[0]}</span>
                    <span className={`ml-auto text-right font-mono leading-tight ${over ? "text-rose-400" : "text-zinc-400"}`}>
                      {its.length}/{o.dayLimit}
                      {mins > 0 && <span className="block text-[0.75rem] font-sans">{formatMinutes(mins)}</span>}
                    </span>
                    <button
                      type="button"
                      aria-label="Remove this day"
                      title="Remove this day (its items go to Not planned)"
                      onClick={() => {
                        setUnplaced((u) => [...u, ...d.assetIds]);
                        setBoard((b) => b && b.filter((x) => x.key !== d.key));
                      }}
                      className="p-1 rounded text-zinc-500 hover:text-rose-300 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="p-3 space-y-2.5 flex-1 min-h-24">
                    {groupsOf(d.assetIds).map(([label, gItems]) => (
                      <div key={label} className="space-y-1">
                        <div
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/plain", label);
                            setDragging(gItems.map((i) => i.assetId));
                          }}
                          onDragEnd={() => setDragging(null)}
                          className="flex items-center gap-1 text-zinc-300 font-medium cursor-grab"
                          title="Drag the whole group"
                        >
                          <GripVertical className="w-3 h-3 text-zinc-600" /> {label} <span className="text-zinc-500 font-normal">×{gItems.length}</span>
                        </div>
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-1">{gItems.map((i) => itemChip(i.assetId))}</div>
                      </div>
                    ))}
                    {d.assetIds.length === 0 && <p className="text-zinc-600 text-center py-4">Drop items here</p>}
                  </div>
                  {(!isWorkDay(d.date, o) || late.length > 0 || early.length > 0 || warn.length > 0 || over) && (
                    <div className="px-3 pb-2 space-y-0.5 text-amber-300">
                      {!isWorkDay(d.date, o) && <p>Not a work day.</p>}
                      {over && <p className="text-rose-400">{overTime ? `Over the ${formatMinutes(o.dayMinutes)} day.` : "Over the item limit."}</p>}
                      {late.length > 0 && <p>Past due on this day: {late.map((i) => i.assetId).join(", ")}</p>}
                      {early.length > 0 && <p>More than {o.maxEarlyDays} days early: {early.map((i) => i.assetId).join(", ")}</p>}
                      {warn.map((w) => (
                        <p key={w.standardId}>
                          Standard {w.standardId}: {w.problem}
                        </p>
                      ))}
                    </div>
                  )}
                  <div className="p-3 border-t border-zinc-800 flex gap-2">
                    <button
                      type="button"
                      disabled={!d.assetIds.length}
                      onClick={() => onOpenDay(d.date, d.assetIds, () => setBoard((b) => b && b.filter((x) => x.key !== d.key)))}
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
                    >
                      Open in day helper
                    </button>
                    <button
                      type="button"
                      disabled={!d.assetIds.length || busy}
                      onClick={() => createDay(d).then(() => notify.success("Work order created"), (e) => notify.error(e))}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" /> Accept
                    </button>
                  </div>
                </section>
              );
            })}

            <section
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging) moveTo(dragging, null);
                setDragging(null);
              }}
              className="rounded-xl border border-dashed border-zinc-700 p-3 space-y-2"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-300">Not planned ({unplaced.length})</span>
                <button
                  type="button"
                  onClick={() => {
                    const last = board[board.length - 1]?.date ?? today;
                    let d = addDays(last, 1);
                    while (!isWorkDay(d, o)) d = addDays(d, 1);
                    setBoard((b) => [...(b ?? []), { key: `d${Date.now()}`, date: d, assetIds: [] }]);
                  }}
                  className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 cursor-pointer"
                >
                  <CalendarPlus className="w-3.5 h-3.5" /> Add a day
                </button>
              </div>
              {unplaced.length === 0 ? <p className="text-zinc-600">Drag items here to leave them out.</p> : <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-1">{unplaced.map(itemChip)}</div>}
            </section>
          </div>

          {shipments.length > 0 && (
            <section className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-2">
              <h3 className="font-semibold text-zinc-200 flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-sky-300" /> Outside calibration (one shipment per contractor)
              </h3>
              {shipments.map((s) => (
                <div key={s.contractorId + s.date} className="flex items-center gap-3">
                  <span className="w-32 text-zinc-300">Ship by {WEEKDAY(s.date)}</span>
                  <span className="flex-1 text-zinc-400">
                    {s.label}: <span className="font-mono text-zinc-200">{s.assetIds.join(", ")}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onSendOut(s.assetIds, s.contractorId || undefined)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    <Truck className="w-3.5 h-3.5" /> Send out…
                  </button>
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {board && (
        <div className="px-6 py-3 border-t border-zinc-800 flex items-center justify-between text-xs">
          <span className="text-zinc-500">
            {board.length} day{board.length === 1 ? "" : "s"} left to accept
          </span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
              Close
            </button>
            <button
              type="button"
              disabled={busy || !board.some((d) => d.assetIds.length)}
              onClick={createAll}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer"
            >
              Create all work orders
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
