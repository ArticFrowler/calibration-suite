import React, { useState } from "react";
import { History, ArrowRight, User, ShieldCheck } from "lucide-react";
import { AuditRevision } from "../types/metrology";

interface Props {
  auditLog: AuditRevision[];
}

export function AuditHistoryPage({ auditLog }: Props) {
  const [filterType, setFilterType] = useState<string>("All");

  const entityTypes = [
    "All",
    "Organization",
    "Sheet Template",
    "Taxonomy",
    "Asset",
    "Calibration Record",
  ];

  const visibleLogs =
    filterType === "All"
      ? auditLog
      : auditLog.filter((item) => item.entityType === filterType);

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 bg-zinc-900/70 p-1 rounded-lg border border-zinc-800/80">
          {entityTypes.map((t) => (
            <button
              key={t}
              onClick={() => setFilterType(t)}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                filterType === t
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="inline-flex items-center gap-1.5 text-xs text-zinc-400 font-mono">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          21 CFR Part 11 / ISO 17025 §7.5 Audit Trail
        </div>
      </div>

      {/* Revision Timeline */}
      <div className="space-y-3">
        {visibleLogs.map((entry) => (
          <div
            key={entry.id}
            className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 space-y-3 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 font-mono text-[11px] text-indigo-300">
                  {entry.entityType}
                </span>
                <span className="font-mono text-zinc-400">{entry.entityId}</span>
                <span className="font-semibold text-zinc-100">{entry.entityName}</span>
                <span className="px-2 py-0.5 rounded-full bg-zinc-800 font-mono text-[10px] text-zinc-300">
                  Rev #{entry.revisionNumber} • {entry.action}
                </span>
              </div>

              <div className="flex items-center gap-4 font-mono text-[11px] text-zinc-400">
                <span className="inline-flex items-center gap-1 text-zinc-300">
                  <User className="w-3 h-3 text-zinc-500" /> {entry.actor}
                </span>
                <span className="inline-flex items-center gap-1">
                  <History className="w-3 h-3 text-zinc-500" /> {entry.timestamp}
                </span>
              </div>
            </div>

            {/* Field-Level Diffs */}
            <div className="rounded-lg bg-zinc-950/80 border border-zinc-800/70 divide-y divide-zinc-800/60">
              {entry.changes.map((chg, idx) => (
                <div
                  key={idx}
                  className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                >
                  <span className="font-medium text-zinc-400 w-48">{chg.field}</span>
                  <div className="flex-1 flex items-center gap-2.5 font-mono">
                    <span className="px-2 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20 line-through">
                      {chg.oldValue}
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                    <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                      {chg.newValue}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}