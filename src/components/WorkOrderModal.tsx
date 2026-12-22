import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CalendarPlus,
  GripVertical,
  CheckCircle2,
  ClipboardList,
  ListOrdered,
  Play,
  Plus,
  Scissors,
  Search,
  ShieldAlert,
  Truck,
  X,
} from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextInput } from "./ui/Field";
import { ReasonModal } from "./AssignAssetsModals";
import { useAssetViews, useDb, useToday, useFormatDate } from "../data/hooks";
import * as api from "../data/api";
import { WorkOrder } from "../types/metrology";
import { withToast } from "../utils/notify";
import { daysBetween } from "../utils/dates";
import {
  PlanItem,
  WO_STATUS_TONE,
  formatMinutes,
  isWorkDay,
  minutesOf,
  needsPlanning,
  orderDay,
  planCandidates,
  planOptions,
  plannedAssets,
  pullInSuggestions,
  standardWarnings,
  toPlanItem,
  trimSuggestions,
  addDays,
  lineDate,
  workOrderStatus,
} from "../utils/planning";

const shortDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const longDayLabel = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

export type WorkOrderTarget = { kind: "existing"; id: string } | { kind: "new"; date: string; assetIds: string[] };

interface Props {
  target: WorkOrderTarget;
  onClose: () => void;
  onCreated?: (wo: WorkOrder) => void;
  onStartCalibration: (assetId: string) => void;
  onSendOut: (assetIds: string[], contractorId?: string) => void;
  onOpenAsset: (assetId: string, recordId?: string) => void;
}

/**
 * A work order (H3): a planned batch of calibrations for one day or several, with the day helper
 * (H4) beside it. Over several days the items are grouped by day and dragged between days. For a new one (from a calendar day or a plan) nothing is saved until "Create work order".
 * On an existing one, each item can be calibrated, skipped with a reason, taken off or reordered.
 */
export function WorkOrderModal({ target, onClose, onCreated, onStartCalibration, onSendOut, onOpenAsset }: Props) {
  const db = useDb();
  const fd = useFormatDate();
  const today = useToday();
  const assets = useAssetViews();
  const wo = target.kind === "existing" ? db.workOrders.find((w) => w.id === target.id) : undefined;
  const isNew = target.kind === "new";
  const status = wo ? workOrderStatus(db, wo) : "Planned";
  const editable = isNew || (wo !== undefined && wo.active && wo.status !== "Done" && wo.status !== "Cancelled" && !wo.contractorId);

  const [date, setDate] = useState(target.kind === "new" ? target.date : wo?.plannedDate ?? today);
  const [assignee, setAssignee] = useState(wo?.assigneeUserId ?? db.currentUserId);
  const [note, setNote] = useState(wo?.note ?? "");
  const [ids, setIds] = useState<string[]>(target.kind === "new" ? target.assetIds : wo?.lines.map((l) => l.assetId) ?? []);
  // The day each item is planned for: a work order can run over several days.
  const initialDays = (): Record<string, string> =>
    target.kind === "new" ? Object.fromEntries(target.assetIds.map((id) => [id, target.date])) : Object.fromEntries((wo?.lines ?? []).map((l) => [l.assetId, lineDate(wo!, l)]));
  const [dayOf, setDayOf] = useState<Record<string, string>>(initialDays);
  const [extraDays, setExtraDays] = useState<string[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropDay, setDropDay] = useState<string | null>(null);
  const [pulled, setPulled] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [skipping, setSkipping] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [saving, whileBusy] = useBusy();

  const o = planOptions(db.settings, today, db.calendarEvents);
  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const items: PlanItem[] = useMemo(
    () => ids.map((id) => byId.get(id)).filter((a): a is NonNullable<typeof a> => Boolean(a)).map((a) => toPlanItem(db, a, today)),
    [ids, byId, db, today]
  );
  const itemById = new Map(items.map((i) => [i.assetId, i]));
  const lineOf = (id: string) => wo?.lines.find((l) => l.assetId === id);
  const dayFor = (id: string) => dayOf[id] ?? date;
  const days = [...new Set([...ids.map(dayFor), ...extraDays])].sort();
  const multi = days.length > 1;
  // The day the helper on the right works on (the first day unless one is picked).
  const [focusPick, setFocusPick] = useState<string | null>(null);
  const focusDay = focusPick && days.includes(focusPick) ? focusPick : days[0] ?? date;
  const openIds = ids.filter((id) => !lineOf(id)?.recordId && !lineOf(id)?.skippedReason && dayFor(id) === focusDay);
  const openItems = openIds.map((id) => itemById.get(id)).filter((x): x is PlanItem => Boolean(x));

  // Pool for pulling in: everything plannable, due up to the earliest-before-due window after the day.
  const pool = useMemo(() => {
    const weeks = Math.max(o.weeks, Math.ceil(((daysBetween(today, date) ?? 0) + o.maxEarlyDays) / 7) + 1);
    return planCandidates(db, assets, { ...o, weeks });
  }, [db, assets, date, today, o.weeks, o.maxEarlyDays]); // eslint-disable-line react-hooks/exhaustive-deps
  const pulls = pullInSuggestions(focusDay, openItems, pool, o).filter((p) => !ids.includes(p.item.assetId));
  const trims = trimSuggestions(openItems, o.dayLimit, o.dayMinutes);
  const totalMinutes = minutesOf(openItems);
  const untimed = openItems.filter((i) => !i.minutes).length;
  const overTime = o.dayMinutes > 0 && totalMinutes > o.dayMinutes;
  const warnings = standardWarnings(focusDay, openItems, assets);
  const planned = plannedAssets(db);

  const searchHits = search.trim()
    ? assets
        .filter((a) => needsPlanning(a) && !ids.includes(a.id))
        .filter((a) => [a.id, a.name, a.model, a.serial, a.subtypeName].some((v) => v?.toLowerCase().includes(search.trim().toLowerCase())))
        .slice(0, 8)
    : [];

  const dirty =
    !wo ||
    date !== wo.plannedDate ||
    assignee !== wo.assigneeUserId ||
    (note.trim() || "") !== (wo.note ?? "") ||
    ids.join() !== wo.lines.map((l) => l.assetId).join() ||
    wo.lines.some((l) => dayOf[l.assetId] !== undefined && dayOf[l.assetId] !== lineDate(wo, l));

  const move = (id: string, d: -1 | 1) =>
    setIds((cur) => {
      const i = cur.indexOf(id);
      const j = i + d;
      if (i < 0 || j < 0 || j >= cur.length) return cur;
      const next = [...cur];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const remove = (id: string) => setIds((cur) => cur.filter((x) => x !== id));
  const add = (more: string[], day = focusDay) => {
    setIds((cur) => [...cur, ...more.filter((m) => !cur.includes(m))]);
    setDayOf((cur) => ({ ...cur, ...Object.fromEntries(more.filter((m) => !cur[m]).map((m) => [m, day])) }));
  };
  const moveToDay = (id: string, day: string) => {
    if (lineOf(id)?.recordId || lineOf(id)?.skippedReason || dayFor(id) === day) return;
    setDayOf((cur) => ({ ...cur, [id]: day }));
    // It goes to the end of that day's list.
    setIds((cur) => {
      const rest = cur.filter((x) => x !== id);
      const lastOfDay = rest.reduce((at, x, i) => (dayFor(x) === day ? i : at), -1);
      const next = [...rest];
      next.splice(lastOfDay < 0 ? next.length : lastOfDay + 1, 0, id);
      return next;
    });
  };
  // Changing the first day moves the whole work order; each item keeps its place in it.
  const shiftStart = (to: string) => {
    const from = days[0] ?? date;
    const n = Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
    setDate(to);
    if (!n) return;
    setDayOf((cur) => Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, lineOf(k)?.recordId ? v : addDays(v, n)])));
    setExtraDays((cur) => cur.map((d) => addDays(d, n)));
    if (focusPick) setFocusPick(addDays(focusPick, n));
  };
  const addDay = () => {
    let d = addDays(days[days.length - 1] ?? date, 1);
    for (let i = 0; i < 14 && !isWorkDay(d, o); i++) d = addDays(d, 1);
    setExtraDays((cur) => [...cur, d]);
    setFocusPick(d);
  };
  const lineDates = () => Object.fromEntries(ids.map((id) => [id, dayFor(id)]));
  // Shown and saved day by day.
  const displayOrder = days.flatMap((d) => ids.filter((id) => dayFor(id) === d));
  const allOpenItems = ids.filter((id) => !lineOf(id)?.recordId && !lineOf(id)?.skippedReason).map((id) => itemById.get(id)).filter((x): x is PlanItem => Boolean(x));

  const save = () =>
    whileBusy(async () => {
      if (isNew) {
        const created = await withToast(
          api.createWorkOrder({ plannedDate: ids.map(dayFor).sort()[0] ?? date, assetIds: ids, lineDates: lineDates(), assigneeUserId: assignee, note }),
          "Work order created"
        );
        onCreated?.(created);
        onClose();
      } else if (wo) {
        const before = wo.lines.map((l) => l.assetId);
        setExtraDays([]);
        await withToast(
          api.updateWorkOrder(wo.id, {
            lineDates: lineDates(),
            assigneeUserId: assignee,
            note,
            addAssetIds: ids.filter((id) => !before.includes(id)),
            removeAssetIds: before.filter((id) => !ids.includes(id)),
            order: displayOrder,
          }),
          "Work order saved"
        );
      }
    });

  const dayOff = days.some((d) => !isWorkDay(d, o));
  const title = wo ? wo.number : "New work order";

  return (
    <Modal open onRequestClose={onClose} size="lg" labelledBy="wo-title">
      <div className="px-6 py-4 border-b border-zinc-800 flex items-center gap-3 text-xs">
        <ClipboardList className="w-5 h-5 text-indigo-400" />
        <div className="flex-1">
          <h2 id="wo-title" className="text-base font-semibold text-zinc-100 flex items-center gap-2">
            {title}
            {wo && <span className={`px-2 py-0.5 rounded-md border text-[0.75rem] font-medium ${WO_STATUS_TONE[status]}`}>{status}</span>}
            {wo?.contractorId && <span className="text-zinc-400 font-normal">Send-out to {db.contractors.find((c) => c.id === wo.contractorId)?.name}</span>}
          </h2>
          <p className="text-zinc-500">
            {isNew
              ? "Nothing is saved until you create it. The helper on the right suggests what to add, what can wait and the order to work in."
              : wo?.cancelledReason
                ? `Cancelled: ${wo.cancelledReason}`
                : `${wo?.lines.filter((l) => l.recordId).length} of ${wo?.lines.length} calibrated`}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_24rem] text-xs">
        {/* The list */}
        <div className="p-6 space-y-4 min-w-0">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <Field
              label={multi ? `Starts (runs ${days.length} days, to ${fd(days[days.length - 1])})` : "Day"}
              hint={dayOff ? `${multi ? "A day in it is" : "It's"} not a work day (Settings › Calendar)` : multi ? "Changing it moves the whole work order" : undefined}
            >
              <input
                type="date"
                aria-label="First day"
                value={days[0] ?? date}
                disabled={!editable}
                onChange={(e) => e.target.value && shiftStart(e.target.value)}
                className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 disabled:opacity-60"
              />
            </Field>
            <Field label="Who's doing it">
              <Select value={assignee} disabled={!editable} onChange={(e) => setAssignee(e.target.value)}>
                {db.users
                  .filter((u) => u.active || u.id === assignee)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label="Note">
              <TextInput value={note} disabled={!editable} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
            </Field>
          </div>

          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <div className="px-4 py-2.5 bg-zinc-900/70 border-b border-zinc-800 flex items-center justify-between">
              <span className="font-semibold text-zinc-200">
                Items ({ids.length}
                {editable ? (multi ? ` over ${days.length} days` : ` of ${o.dayLimit} a day`) : ""})
                {multi ? (
                  <span className="ml-3 font-normal text-zinc-400">
                    ≈ {formatMinutes(minutesOf(allOpenItems))} in all{editable ? "" : " left"}
                  </span>
                ) : (
                  <span className={`ml-3 font-normal ${overTime ? "text-rose-400" : "text-zinc-400"}`}>
                    ≈ {formatMinutes(totalMinutes)}
                    {o.dayMinutes > 0 ? ` of ${formatMinutes(o.dayMinutes)}` : ""}
                    {editable ? "" : " left"}
                  </span>
                )}
                {untimed > 0 && (
                  <span className="ml-2 font-normal text-zinc-500">
                    ({untimed} with no time on its sheet)
                  </span>
                )}
              </span>
              {editable && ids.length > 0 && (
                <button type="button" onClick={addDay} title="Add the next work day, then drag items onto it" className="inline-flex items-center gap-1.5 text-indigo-300 hover:text-indigo-200 cursor-pointer mr-3">
                  <CalendarPlus className="w-3.5 h-3.5" /> Add a day
                </button>
              )}
              {editable && ids.length > 1 && (
                <button
                  type="button"
                  onClick={() => setIds((cur) => [...orderDay(items.filter((i) => openIds.includes(i.assetId))).map((i) => i.assetId), ...cur.filter((id) => !openIds.includes(id))])}
                  className="inline-flex items-center gap-1.5 text-indigo-300 hover:text-indigo-200 cursor-pointer"
                >
                  <ListOrdered className="w-3.5 h-3.5" /> Order for fewest setups
                </button>
              )}
            </div>
            {ids.length === 0 ? (
              <p className="p-6 text-center text-zinc-500">No items yet. Pull some in or search on the right.</p>
            ) : (
              <div>
                {days.map((day) => {
                  const dayIds = ids.filter((id) => dayFor(id) === day);
                  const dayItems = dayIds.filter((id) => !lineOf(id)?.recordId && !lineOf(id)?.skippedReason).map((id) => itemById.get(id)).filter((x): x is PlanItem => Boolean(x));
                  const mins = minutesOf(dayItems);
                  return (
                    <section
                      key={day}
                      aria-label={multi ? `Day ${shortDay(day)}` : undefined}
                      onDragOver={(e) => {
                        if (!dragId || !multi) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dropDay !== day) setDropDay(day);
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropDay((d) => (d === day ? null : d));
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const id = e.dataTransfer.getData("text/plain") || dragId;
                        if (id) moveToDay(id, day);
                        setDragId(null);
                        setDropDay(null);
                      }}
                      className={`${multi ? "border-b border-zinc-800 last:border-b-0" : ""} ${dropDay === day ? "bg-indigo-500/10 ring-1 ring-inset ring-indigo-500/60" : ""}`}
                    >
                      {multi && (
                        <button
                          type="button"
                          onClick={() => setFocusPick(day)}
                          title="The helper on the right works on this day"
                          className={`w-full flex items-center gap-2 px-4 py-1.5 text-left cursor-pointer ${focusDay === day && editable ? "bg-indigo-500/10 text-indigo-200" : "bg-zinc-900/40 text-zinc-300"}`}
                        >
                          <span className="font-semibold">{longDayLabel(day)}</span>
                          {!isWorkDay(day, o) && <span className="text-amber-300">not a work day</span>}
                          <span className="text-zinc-400">
                            {dayIds.length} item{dayIds.length === 1 ? "" : "s"}
                            {mins > 0 && ` · ≈ ${formatMinutes(mins)}`}
                            {o.dayMinutes > 0 && mins > o.dayMinutes && <span className="text-rose-400"> (over the {formatMinutes(o.dayMinutes)} day)</span>}
                          </span>
                          {focusDay === day && editable && <span className="ml-auto text-[0.75rem] text-indigo-300">helper on this day</span>}
                        </button>
                      )}
                      <div className="divide-y divide-zinc-800/70">
                        {dayIds.map((id) => {
                          const idx = displayOrder.indexOf(id);
                  const a = byId.get(id);
                  const it = itemById.get(id);
                  const line = lineOf(id);
                  const rec = line?.recordId ? db.records.find((r) => r.recordId === line.recordId) : undefined;
                  const early = a?.dueDate ? daysBetween(dayFor(id), a.dueDate) : null;
                  const elsewhere = planned.get(id);
                  const otherWo = elsewhere && elsewhere.workOrderId !== wo?.id ? db.workOrders.find((w) => w.id === elsewhere.workOrderId) : undefined;
                  const hasDraft = db.drafts.some((d) => d.active && d.assetId === id);
                  const canMove = Boolean(editable && !line?.recordId && !line?.skippedReason);
                  return (
                    <div
                      key={id}
                      draggable={canMove}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", id);
                        e.dataTransfer.effectAllowed = "move";
                        setDragId(id);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setDropDay(null);
                      }}
                      className={`px-4 py-2.5 flex items-center gap-3 ${canMove && multi ? "cursor-grab active:cursor-grabbing" : ""} ${dragId === id ? "opacity-40" : ""}`}
                    >
                      {canMove && multi && <GripVertical className="w-3.5 h-3.5 -mr-2 text-zinc-600 shrink-0" aria-hidden />}
                      <span className="w-5 text-right font-mono text-zinc-500">{idx + 1}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <button type="button" onClick={() => onOpenAsset(id)} className="font-mono text-indigo-400 hover:underline cursor-pointer">
                            {id}
                          </button>
                          <span className="text-zinc-100 truncate">{a?.name ?? "Unknown asset"}</span>
                        </div>
                        <div className="text-zinc-500 truncate">
                          {a?.dueDate ? `Due ${fd(a.dueDate)}` : "No due date"}
                          {early !== null && (early < 0 ? ` · ${-early} days overdue on this day` : early > 0 ? ` · ${early} days early` : " · due this day")}
                          {it && ` · ${it.templateLabel}`}
                          {it?.minutes ? ` · ${formatMinutes(it.minutes)}` : ""}
                          {it && it.standards.length > 0 && ` · ${it.standards.join(", ")}`}
                        </div>
                        {otherWo && <div className="text-amber-300">Also on {otherWo.number} ({fd(otherWo.plannedDate)}); it can only be on one.</div>}
                      </div>
                      {rec ? (
                        <button
                          type="button"
                          onClick={() => onOpenAsset(id, rec.recordId)}
                          className="inline-flex items-center gap-1 text-emerald-400 hover:underline cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> {rec.certNumber}
                        </button>
                      ) : line?.skippedReason ? (
                        <span className="text-zinc-500 max-w-60 truncate" title={line.skippedReason}>
                          Skipped: {line.skippedReason}
                        </span>
                      ) : (
                        <>
                          {wo && !dirty && editable && a?.custody !== "At contractor" && (
                            a?.calibrationProvider === "External" ? (
                              <button
                                type="button"
                                onClick={() => onSendOut([id], a.assignedContractorId)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                              >
                                <Truck className="w-3.5 h-3.5" /> Send out
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onStartCalibration(id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                              >
                                <Play className="w-3.5 h-3.5" /> {hasDraft ? "Resume" : "Calibrate"}
                              </button>
                            )
                          )}
                          {wo && !dirty && editable && (
                            <button type="button" onClick={() => setSkipping(id)} className="px-2 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
                              Skip
                            </button>
                          )}
                          {editable && multi && (
                            <select
                              aria-label={`Day for ${id}`}
                              value={dayFor(id)}
                              onChange={(e) => moveToDay(id, e.target.value)}
                              className="h-7 px-1.5 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-300"
                            >
                              {days.map((d) => (
                                <option key={d} value={d}>
                                  {shortDay(d)}
                                </option>
                              ))}
                            </select>
                          )}
                          {editable && (
                            <span className="flex items-center">
                              <button type="button" aria-label={`Move ${id} up`} onClick={() => move(id, -1)} className="p-1 rounded text-zinc-500 hover:text-zinc-200 cursor-pointer">
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button type="button" aria-label={`Move ${id} down`} onClick={() => move(id, 1)} className="p-1 rounded text-zinc-500 hover:text-zinc-200 cursor-pointer">
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button type="button" aria-label={`Take ${id} off`} title="Take off" onClick={() => remove(id)} className="p-1 rounded text-zinc-500 hover:text-rose-300 cursor-pointer">
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  );
                        })}
                        {multi && dayIds.length === 0 && (
                          <p className="px-4 py-3 text-center text-zinc-600">{editable ? "Drag items here, or pick this day on an item." : "Nothing this day."}</p>
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
          {wo && dirty && editable && <p className="text-amber-300">Save your changes to start calibrations from this list.</p>}
        </div>

        {/* Day helper */}
        {editable && (
          <aside className="p-5 border-t xl:border-t-0 xl:border-l border-zinc-800 bg-zinc-900/40 space-y-5">
            <h3 className="text-sm font-semibold text-zinc-200">
              Day helper
              {multi && <span className="block text-xs font-normal text-indigo-300">{longDayLabel(focusDay)}: click a day's heading to switch</span>}
            </h3>

            <section className="space-y-2">
              <h4 className="flex items-center gap-1.5 font-semibold text-zinc-300">
                <ShieldAlert className="w-3.5 h-3.5" /> Standards
              </h4>
              {warnings.length === 0 ? (
                <p className="text-zinc-500">{openItems.some((i) => i.standards.length) ? "The standards these need are usable on this day." : "No standards known yet for these items."}</p>
              ) : (
                warnings.map((w) => (
                  <p key={w.standardId} className="text-amber-300">
                    {w.standardId} {w.name}: {w.problem}. Needed by {w.assetIds.join(", ")}.
                  </p>
                ))
              )}
            </section>

            {trims.length > 0 && (
              <section className="space-y-2">
                <h4 className="flex items-center gap-1.5 font-semibold text-zinc-300">
                  <Scissors className="w-3.5 h-3.5" /> Trim to fit
                </h4>
                <p className="text-zinc-400">
                  {openItems.length > o.dayLimit
                    ? `${openItems.length} items is over the limit of ${o.dayLimit}.`
                    : `About ${formatMinutes(totalMinutes)} is over the ${formatMinutes(o.dayMinutes)} day.`}{" "}
                  These are due latest and can wait:
                </p>
                <p className="font-mono text-zinc-300">{trims.map((t) => t.assetId).join(", ")}</p>
                <button
                  type="button"
                  onClick={() => setIds((cur) => cur.filter((id) => !trims.some((t) => t.assetId === id)))}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                >
                  Take these off
                </button>
              </section>
            )}

            <section className="space-y-2">
              <h4 className="flex items-center gap-1.5 font-semibold text-zinc-300">
                <Plus className="w-3.5 h-3.5" /> Pull in more
              </h4>
              {pulls.length === 0 ? (
                <p className="text-zinc-500">
                  {openItems.length ? `Nothing else of the same type, sheet or standard is due within ${o.maxEarlyDays} days of this day.` : "Add an item first."}
                </p>
              ) : (
                <>
                  <p className="text-zinc-500">Due within {o.maxEarlyDays} days after this day and sharing a setup:</p>
                  <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                    {pulls.map((p) => (
                      <label key={p.item.assetId} className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pulled.includes(p.item.assetId)}
                          onChange={(e) => setPulled(e.target.checked ? [...pulled, p.item.assetId] : pulled.filter((x) => x !== p.item.assetId))}
                          className="mt-0.5 accent-indigo-500"
                        />
                        <span>
                          <span className="font-mono text-indigo-300">{p.item.assetId}</span> <span className="text-zinc-200">{p.item.name}</span>
                          <span className="block text-zinc-500">
                            {p.item.overdue ? "overdue" : `due ${fd(p.item.dueDate)}`} · {p.reason}
                            {p.item.minutes ? ` · ${formatMinutes(p.item.minutes)}` : ""}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={!pulled.length}
                      onClick={() => {
                        add(pulled);
                        setPulled([]);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40 cursor-pointer"
                    >
                      Add {pulled.length || ""}
                    </button>
                    <button type="button" onClick={() => setPulled(pulls.map((p) => p.item.assetId))} className="px-2.5 py-1.5 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
                      Tick all
                    </button>
                  </div>
                </>
              )}
            </section>

            <section className="space-y-2">
              <h4 className="flex items-center gap-1.5 font-semibold text-zinc-300">
                <Search className="w-3.5 h-3.5" /> Add any item
              </h4>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ID, name, model, serial…"
                className="w-full h-8 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
              />
              {searchHits.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    add([a.id]);
                    setSearch("");
                  }}
                  className="w-full text-left px-2 py-1.5 rounded-md hover:bg-zinc-800 cursor-pointer"
                >
                  <span className="font-mono text-indigo-300">{a.id}</span> {a.name}
                  <span className="block text-zinc-500">
                    {a.dueDate ? `due ${fd(a.dueDate)}` : "no due date"}
                    {planned.get(a.id) ? ` · already on a work order` : ""}
                  </span>
                </button>
              ))}
            </section>
          </aside>
        )}
      </div>

      <div className="px-6 py-3 border-t border-zinc-800 flex items-center justify-between text-xs">
        <div>
          {wo && editable && (
            <button type="button" onClick={() => setCancelling(true)} className="px-3 py-2 rounded-lg text-rose-300 hover:bg-rose-500/10 cursor-pointer">
              Cancel work order
            </button>
          )}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            {editable && dirty && wo ? "Discard changes" : "Close"}
          </button>
          {editable && (isNew || dirty) && (
            <button
              type="button"
              disabled={saving || ids.length === 0}
              onClick={save}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-40 cursor-pointer"
            >
              {isNew ? "Create work order" : "Save changes"}
            </button>
          )}
        </div>
      </div>

      <ReasonModal
        open={skipping !== null}
        title={`Skip ${skipping} on ${wo?.number}?`}
        message="It stays on the work order as skipped and goes back into planning."
        confirmLabel="Skip it"
        tone="primary"
        suggestions={["Not found", "In use on the floor", "Moved to another day", "Sent out instead"]}
        onClose={() => setSkipping(null)}
        onSubmit={(reason) => withToast(api.skipWorkOrderLine(wo!.id, skipping!, reason), `${skipping} skipped`)}
      />
      <ReasonModal
        open={cancelling}
        title={`Cancel ${wo?.number}?`}
        message="Items not yet calibrated are skipped and go back into planning. Calibrations already done stay linked."
        confirmLabel="Cancel work order"
        onClose={() => setCancelling(false)}
        onSubmit={(reason) => withToast(api.cancelWorkOrder(wo!.id, reason), `${wo?.number} cancelled`)}
      />
    </Modal>
  );
}
