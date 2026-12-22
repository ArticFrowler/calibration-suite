import { downloadCsv } from "../utils/csv";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileBarChart, Printer } from "lucide-react";
import { useAssetViews, useDb, useFormatDate, useToday } from "../data/hooks";
import { buildReport, reportCsv, ReportId, REPORTS } from "../utils/reports";
import { addDays } from "../utils/planning";

/**
 * Reports: in-house savings by month, gauges calibrated, overdue, coming due, out-of-tolerance
 * finds and spend by vendor. Each can be printed or saved as CSV for Excel.
 */
export function ReportsPage({ onOpenAsset }: { onOpenAsset: (id: string) => void }) {
  const db = useDb();
  const assets = useAssetViews();
  const today = useToday();
  const fd = useFormatDate();
  const [id, setId] = useState<ReportId>("savings");
  const [mode, setMode] = useState<"month" | "range">("month");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const [to, setTo] = useState(today);
  const [within, setWithin] = useState(db.settings.dueSoonDays || 30);
  const [printing, setPrinting] = useState(false);
  const def = REPORTS.find((r) => r.id === id)!;

  const range = useMemo(() => {
    if (mode === "range") return { from, to };
    const start = `${month}-01`;
    const [y, m] = month.split("-").map(Number);
    const end = addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`, -1);
    return { from: start, to: end };
  }, [mode, month, from, to]);
  const report = useMemo(() => buildReport(id, db, assets, { ...range, today, dueWithinDays: within }), [id, db, assets, range, today, within]);
  const title = `${def.label}${def.period ? ` — ${mode === "month" ? new Date(`${month}-15T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" }) : `${fd(range.from)} to ${fd(range.to)}`}` : ` — as of ${fd(today)}`}`;

  const csv = () => void downloadCsv(`${def.label.replace(/[^A-Za-z0-9 ]/g, "")} ${def.period ? `${range.from} to ${range.to}` : today}.csv`, reportCsv(report));
  const print = () => {
    setPrinting(true);
    window.setTimeout(() => {
      window.print();
      setPrinting(false);
    }, 80);
  };
  const tone = (t?: string) => (t === "good" ? "text-emerald-300" : t === "bad" ? "text-rose-300" : t === "warn" ? "text-amber-300" : "text-zinc-100");
  const cellText = (ci: number, v: string) => (ci === 0 && /^\d{4}-\d{2}-\d{2}$/.test(v) ? fd(v) : /^\d{4}-\d{2}-\d{2}$/.test(v) ? fd(v) : v);

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap gap-1.5">
        {REPORTS.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => setId(r.id)}
            className={`px-3 py-1.5 rounded-lg border cursor-pointer ${id === r.id ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-100" : "border-zinc-800 text-zinc-300 hover:border-zinc-600"}`}
          >
            {r.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 min-w-[16rem] text-zinc-400">{def.hint}</p>
        {def.period && (
          <>
            <select aria-label="Period" value={mode} onChange={(e) => setMode(e.target.value as "month" | "range")} className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100">
              <option value="month">A month</option>
              <option value="range">Dates</option>
            </select>
            {mode === "month" ? (
              <input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" />
            ) : (
              <>
                <input type="date" aria-label="From" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" />
                <span className="text-zinc-500">to</span>
                <input type="date" aria-label="To" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" />
              </>
            )}
          </>
        )}
        {id === "due-soon" && (
          <label className="flex items-center gap-1.5 text-zinc-300">
            Within
            <input aria-label="Days" inputMode="numeric" value={within} onChange={(e) => setWithin(Math.max(1, Math.min(365, Number(e.target.value) || 1)))} className="w-14 h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-right font-mono" />
            days
          </label>
        )}
        <button type="button" onClick={csv} disabled={!report.rows.length} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 disabled:opacity-40 cursor-pointer">
          <Download className="w-3.5 h-3.5" /> CSV
        </button>
        <button type="button" onClick={print} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
          <Printer className="w-3.5 h-3.5" /> Print
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {report.headlines.map((h) => (
          <div key={h.label} className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80">
            <div className="text-zinc-400">{h.label}</div>
            <div className={`text-2xl font-semibold font-mono ${tone(h.tone)}`}>{h.value}</div>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-zinc-800 overflow-x-auto">
        <table className="w-full">
          <thead className="bg-zinc-900/80 text-zinc-400">
            <tr>
              {report.columns.map((c, ci) => (
                <th key={c} className={`px-3 py-2 font-medium ${report.numeric.includes(ci) ? "text-right" : "text-left"}`}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70">
            {report.rows.map((row, ri) => {
              const aid = report.assetIds?.[ri];
              return (
                <tr key={ri} onClick={aid ? () => onOpenAsset(aid) : undefined} className={aid ? "cursor-pointer hover:bg-zinc-800/40" : ""}>
                  {row.map((v, ci) => (
                    <td key={ci} className={`px-3 py-2 ${report.numeric.includes(ci) ? "text-right font-mono" : ""} ${ci === report.assetCol && aid ? "font-mono text-indigo-300" : "text-zinc-200"} ${v === "not set" ? "text-amber-300" : ""}`}>
                      {cellText(ci, v)}
                    </td>
                  ))}
                </tr>
              );
            })}
            {report.rows.length === 0 && (
              <tr>
                <td colSpan={report.columns.length} className="px-3 py-10 text-center text-zinc-500">
                  <FileBarChart className="w-5 h-5 mx-auto mb-1.5 text-zinc-600" />
                  Nothing for this report{def.period ? " in this period" : ""}.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {report.note && <p className="text-amber-300">{report.note}</p>}

      {printing &&
        createPortal(
          <div className="print-root" aria-hidden>
            <div style={{ padding: "16mm", fontFamily: "system-ui, sans-serif", color: "#111", fontSize: "10pt" }}>
              <div style={{ display: "flex", justifyContent: "space-between", borderBottom: "1px solid #999", paddingBottom: 6, marginBottom: 10 }}>
                <strong style={{ fontSize: "13pt" }}>{db.settings.companyName || "Calibration lab"}</strong>
                <span>{title}</span>
              </div>
              <div style={{ display: "flex", gap: 24, marginBottom: 10 }}>
                {report.headlines.map((h) => (
                  <div key={h.label}>
                    <div style={{ color: "#555" }}>{h.label}</div>
                    <div style={{ fontWeight: 700, fontSize: "12pt" }}>{h.value}</div>
                  </div>
                ))}
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    {report.columns.map((c, ci) => (
                      <th key={c} style={{ textAlign: report.numeric.includes(ci) ? "right" : "left", borderBottom: "1px solid #444", padding: "3px 4px" }}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((v, ci) => (
                        <td key={ci} style={{ textAlign: report.numeric.includes(ci) ? "right" : "left", borderBottom: "1px solid #ddd", padding: "3px 4px" }}>
                          {cellText(ci, v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {report.note && <p style={{ marginTop: 8, color: "#555" }}>{report.note}</p>}
              <p style={{ marginTop: 12, color: "#777" }}>Printed {fd(today)}</p>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
