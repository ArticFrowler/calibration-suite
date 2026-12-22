import { useMemo, useState } from "react";
import { ArrowRight, Download, History, Search, ShieldCheck, X } from "lucide-react";
import { AuditRevision } from "../types/metrology";
import { useDb, useToday } from "../data/hooks";
import { OPENABLE_TYPES, auditAboutAsset, auditCsv, auditSearchText } from "../data/audit";
import { downloadCsv } from "../utils/csv";
import { addDays } from "../utils/planning";
import { notify } from "../utils/notify";

export interface AuditFocus {
  type: string;
  id: string;
  name: string;
}

interface Props {
  /** Opens the item an entry is about (I10). */
  onOpen: (entry: AuditRevision) => void;
  /** Opens with one item's history showing (from the asset view). */
  initialFocus?: AuditFocus;
}

const PAGE = 100;
/** Older entries may still say "Organization"; they belong under Contractor. */
const typeOf = (e: AuditRevision) => (e.entityType === ("Organization" as string) ? "Contractor" : e.entityType);
/** Internal IDs (long generated ones) aren't worth showing when the name already identifies the item. */
const showId = (e: AuditRevision) => e.entityId.length <= 16 && e.entityId !== e.entityName;
const shortName = (e: AuditRevision) => (e.entityName.startsWith(`${e.entityId} `) ? e.entityName.slice(e.entityId.length + 1) : e.entityName);

const ACTION_TONE: Record<string, string> = {
  Created: "text-emerald-300",
  Updated: "text-sky-300",
  Certified: "text-indigo-300",
  Deactivated: "text-rose-300",
  Reactivated: "text-emerald-300",
  Imported: "text-amber-300",
  "Alert dismissed": "text-zinc-400",
};

function dayHeading(date: string, today: string) {
  if (date === today) return "Today";
  if (date === addDays(today, -1)) return "Yesterday";
  return new Date(date + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

/**
 * Audit History (D6 step 12): every change, who and when. Search, filter by kind, action, person
 * and dates, open one item's whole history, open the item itself, and export what's showing as CSV.
 * Read-only: the log can't be edited or deleted.
 */
export function AuditHistoryPage({ onOpen, initialFocus }: Props) {
  const db = useDb();
  const today = useToday();
  const log = db.auditLog;
  const [search, setSearch] = useState("");
  const [type, setType] = useState("All");
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [focus, setFocus] = useState<AuditFocus | null>(initialFocus ?? null);
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const inFocus = (e: AuditRevision) =>
    !focus ||
    (focus.type === "Asset" ? auditAboutAsset(db, e, focus.id) : typeOf(e) === (focus.type === "Organization" ? "Contractor" : focus.type) && e.entityId === focus.id);

  // Everything but the kind filter, so the kind chips can show counts.
  const base = useMemo(() => {
    const q = search.trim().toLowerCase();
    return log.filter(
      (e) =>
        inFocus(e) &&
        (!action || e.action === action) &&
        (!actor || e.actorId === actor) &&
        (!from || e.timestamp.slice(0, 10) >= from) &&
        (!to || e.timestamp.slice(0, 10) <= to) &&
        (!q || q.split(/\s+/).every((w) => auditSearchText(e).includes(w)))
    );
  }, [log, search, action, actor, from, to, focus, db]); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = type === "All" ? base : base.filter((e) => typeOf(e) === type);
  const counts = new Map<string, number>();
  for (const e of base) counts.set(typeOf(e), (counts.get(typeOf(e)) ?? 0) + 1);
  const types = ["All", ...[...new Set(log.map(typeOf))].sort()];
  const actions = [...new Set(log.map((e) => e.action))].sort();
  const actors = [...new Map(log.map((e) => [e.actorId, e.actor])).entries()].sort((a, b) => a[1].localeCompare(b[1]));

  const preset = (days: number | null) => {
    if (days === null) {
      setFrom("");
      setTo("");
    } else {
      setFrom(addDays(today, -(days - 1)));
      setTo(today);
    }
    setShown(PAGE);
  };
  const activePreset = !from && !to ? "all" : to === today ? ({ [today]: "1", [addDays(today, -6)]: "7", [addDays(today, -29)]: "30" } as Record<string, string>)[from] : undefined;
  const filtered = Boolean(search || type !== "All" || action || actor || from || to);

  const exportCsv = () => {
    if (!visible.length) return;
    const name = `audit-history${focus ? `-${focus.id}` : ""}-${today}.csv`;
    downloadCsv(name, auditCsv(visible));
    notify.success(`Exported ${visible.length} entr${visible.length === 1 ? "y" : "ies"} to ${name}`);
  };

  // Group the page by day.
  const page = visible.slice(0, shown);
  const groups: [string, AuditRevision[]][] = [];
  for (const e of page) {
    const d = e.timestamp.slice(0, 10);
    if (groups.length && groups[groups.length - 1][0] === d) groups[groups.length - 1][1].push(e);
    else groups.push([d, [e]]);
  }

  return (
    <div className="space-y-4 text-xs">
      {focus && (
        <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-indigo-500/10 border border-indigo-500/30">
          <History className="w-4 h-4 text-indigo-300" />
          <span className="text-zinc-200">
            History of <span className={focus.name ? "font-mono text-indigo-300" : "text-zinc-100"}>{focus.name ? focus.id : log.find((x) => x.entityId === focus.id)?.entityName ?? focus.id}</span> {focus.name}
            {focus.type === "Asset" && <span className="text-zinc-400"> (with its calibrations, work orders and send-outs)</span>}
          </span>
          <span className="text-zinc-400">
            {base.length} entr{base.length === 1 ? "y" : "ies"}
          </span>
          <span className="flex-1" />
          <button type="button" onClick={() => setFocus(null)} className="inline-flex items-center gap-1 text-zinc-300 hover:text-zinc-100 cursor-pointer">
            <X className="w-3.5 h-3.5" /> Show everything
          </button>
        </div>
      )}

      {/* Search and filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-64 max-w-xl">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setShown(PAGE);
            }}
            placeholder="Search IDs, names, fields, values, people…"
            aria-label="Search the audit history"
            className="w-full h-9 pl-9 pr-3 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
          />
        </div>
        <select aria-label="Action" value={action} onChange={(e) => setAction(e.target.value)} className={`h-9 px-2.5 rounded-lg bg-zinc-900 border text-zinc-200 ${action ? "border-indigo-500/60" : "border-zinc-800"}`}>
          <option value="">Action: any</option>
          {actions.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <select aria-label="Who" value={actor} onChange={(e) => setActor(e.target.value)} className={`h-9 px-2.5 rounded-lg bg-zinc-900 border text-zinc-200 ${actor ? "border-indigo-500/60" : "border-zinc-800"}`}>
          <option value="">Who: anyone</option>
          {actors.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <span className="flex items-center gap-1.5 text-zinc-400">
          <input type="date" aria-label="From" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="h-9 px-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-200" />
          to
          <input type="date" aria-label="To" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="h-9 px-2 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-200" />
        </span>
        <div className="flex rounded-lg bg-zinc-900/60 border border-zinc-800 p-0.5">
          {(
            [
              ["1", "Today", 1],
              ["7", "7 days", 7],
              ["30", "30 days", 30],
              ["all", "All time", null],
            ] as [string, string, number | null][]
          ).map(([k, label, days]) => (
            <button
              key={k}
              type="button"
              onClick={() => preset(days)}
              className={`px-2.5 py-1.5 rounded-md cursor-pointer ${activePreset === k ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <button
          type="button"
          disabled={!visible.length}
          onClick={exportCsv}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" /> Export {visible.length === log.length ? "all" : visible.length} (CSV)
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {types.map((t) => {
          const n = t === "All" ? base.length : (counts.get(t) ?? 0);
          return (
            <button
              key={t}
              type="button"
              onClick={() => {
                setType(t);
                setShown(PAGE);
              }}
              className={`px-2.5 py-1 rounded-md border cursor-pointer ${
                type === t ? "bg-zinc-800 border-zinc-600 text-zinc-100" : n ? "border-zinc-800 text-zinc-400 hover:text-zinc-200" : "border-zinc-800/50 text-zinc-600"
              }`}
            >
              {t} <span className="font-mono text-zinc-500">{n}</span>
            </button>
          );
        })}
        {filtered && (
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setType("All");
              setAction("");
              setActor("");
              setFrom("");
              setTo("");
            }}
            className="ml-2 text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            Clear filters
          </button>
        )}
        <span className="flex-1" />
        <span className="inline-flex items-center gap-1.5 text-zinc-500">
          <ShieldCheck className="w-4 h-4 text-emerald-400" /> Append-only: entries can't be changed or removed
        </span>
      </div>

      {visible.length === 0 ? (
        <p className="p-10 rounded-xl bg-zinc-900/40 border border-zinc-800 text-center text-zinc-400">No entries match.</p>
      ) : (
        <div className="space-y-5">
          {groups.map(([day, entries]) => (
            <section key={day} className="space-y-2">
              <h3 className="sticky -top-6 z-10 py-1.5 bg-zinc-950/95 backdrop-blur font-semibold text-zinc-300">
                {dayHeading(day, today)} <span className="font-normal text-zinc-500">· {entries.length}</span>
              </h3>
              <div className="rounded-xl bg-zinc-900/40 border border-zinc-800/80 divide-y divide-zinc-800/70">
                {entries.map((e) => {
                  const expanded = open.has(e.id);
                  const changes = expanded ? e.changes : e.changes.slice(0, 3);
                  const canOpen = OPENABLE_TYPES.has(e.entityType);
                  return (
                    <div key={e.id} className="px-4 py-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="w-12 font-mono text-zinc-500">{e.timestamp.slice(11, 16)}</span>
                        <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">{typeOf(e)}</span>
                        {canOpen ? (
                          <button
                            type="button"
                            onClick={() => onOpen(e)}
                            title="Open"
                            className="inline-flex items-baseline gap-2 text-left hover:underline decoration-indigo-400/60 cursor-pointer"
                          >
                            {showId(e) && <span className="font-mono text-indigo-300">{e.entityId}</span>}
                            <span className="font-semibold text-zinc-100">{shortName(e)}</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-baseline gap-2">
                            {showId(e) && <span className="font-mono text-zinc-400">{e.entityId}</span>}
                            <span className="font-semibold text-zinc-100">{shortName(e)}</span>
                          </span>
                        )}
                        <span className={ACTION_TONE[e.action] ?? "text-zinc-300"}>{e.action}</span>
                        <span className="text-zinc-500" title={`Change ${e.revisionNumber} to this item`}>
                          Change {e.revisionNumber}
                        </span>
                        <span className="flex-1" />
                        <span className="text-zinc-300">{e.actor}</span>
                        {!(focus && focus.type === typeOf(e) && focus.id === e.entityId) && (
                          <button
                            type="button"
                            onClick={() => {
                              setFocus({ type: typeOf(e), id: e.entityId, name: showId(e) ? shortName(e) : "" });
                              setShown(PAGE);
                            }}
                            className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                            title="Show only this item's history"
                          >
                            <History className="w-3.5 h-3.5" /> History
                          </button>
                        )}
                      </div>
                      {e.changes.length > 0 && (
                        <div className="ml-14 rounded-lg bg-zinc-950/70 border border-zinc-800/70 divide-y divide-zinc-800/60">
                          {changes.map((c, i) => (
                            <div key={i} className="px-3 py-1.5 grid grid-cols-[minmax(8rem,14rem)_1fr] gap-3 items-start">
                              <span className="text-zinc-400">{c.field}</span>
                              <span className="flex flex-wrap items-center gap-2 font-mono min-w-0">
                                {c.oldValue !== "—" && <span className="text-rose-300/90 line-through decoration-rose-400/40 break-all">{c.oldValue}</span>}
                                {c.oldValue !== "—" && <ArrowRight className="w-3 h-3 text-zinc-600 shrink-0" />}
                                <span className="text-emerald-300/90 break-all">{c.newValue}</span>
                              </span>
                            </div>
                          ))}
                          {e.changes.length > 3 && (
                            <button
                              type="button"
                              onClick={() => setOpen((s) => {
                                const n = new Set(s);
                                if (n.has(e.id)) n.delete(e.id);
                                else n.add(e.id);
                                return n;
                              })}
                              className="w-full px-3 py-1.5 text-left text-indigo-300 hover:text-indigo-200 cursor-pointer"
                            >
                              {expanded ? "Show less" : `Show ${e.changes.length - 3} more`}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
          {visible.length > shown && (
            <button type="button" onClick={() => setShown((n) => n + PAGE)} className="w-full py-2.5 rounded-xl bg-zinc-900/60 border border-zinc-800 text-zinc-300 hover:text-zinc-100 cursor-pointer">
              Show {Math.min(PAGE, visible.length - shown)} more of {visible.length - shown}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
