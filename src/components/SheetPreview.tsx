import { Info } from "lucide-react";
import { SheetSection } from "../types/metrology";
import { evaluateToleranceFormula, toleranceLimits } from "../utils/metrologyMath";

/**
 * A sheet laid out the way a technician sees it during a run (D5 step 8): each section, the value
 * to apply, the expected reading with its low and high limits, and an empty reading box.
 * Read-only; nothing here is saved.
 */
export function SheetPreview({ sections }: { sections: SheetSection[] }) {
  let n = 0;
  return (
    <div className="space-y-4 text-xs">
      {sections.map((sec) => (
        <div key={sec.id} className="rounded-xl border border-zinc-800 overflow-hidden">
          <div className="px-4 py-2 bg-zinc-900 border-b border-zinc-800 font-semibold text-zinc-100">
            {sec.functionName || "Untitled section"}
          </div>
          {sec.rows.length === 0 ? (
            <div className="px-4 py-3 text-zinc-500">No points in this section.</div>
          ) : (
            <table className="w-full">
              <thead className="bg-zinc-950/80 text-zinc-500">
                <tr>
                  <th className="px-3 py-1.5 text-left font-medium w-10">#</th>
                  <th className="px-3 py-1.5 text-left font-medium">Point</th>
                  <th className="px-3 py-1.5 text-right font-medium">Apply</th>
                  <th className="px-3 py-1.5 text-right font-medium">Expected</th>
                  <th className="px-3 py-1.5 text-right font-medium">Low limit</th>
                  <th className="px-3 py-1.5 text-right font-medium">High limit</th>
                  <th className="px-3 py-1.5 text-left font-medium w-36">Reading</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {sec.rows.map((row) => {
                  if (row.rowKind === "label") {
                    return (
                      <tr key={row.id} className="bg-amber-500/5">
                        <td colSpan={7} className="px-3 py-1.5 font-medium text-amber-200">
                          {row.parameter}
                        </td>
                      </tr>
                    );
                  }
                  n += 1;
                  if (row.rowKind === "check" || row.rowKind === "input" || (row.rowKind === "calc" && !row.toleranceSpec.trim())) {
                    return (
                      <tr key={row.id} className="align-top">
                        <td className="px-3 py-1.5 font-mono text-zinc-500">{n}</td>
                        <td className="px-3 py-1.5 text-zinc-100">
                          {row.parameter}
                          {row.tag && <span className="ml-1.5 font-mono text-violet-300">[{row.tag}]</span>}
                        </td>
                        <td colSpan={4} className="px-3 py-1.5 text-zinc-400">
                          {row.rowKind === "check"
                            ? "Pass / Fail / N/A"
                            : row.rowKind === "input"
                              ? `Written down${row.presetValue !== undefined ? `, starts at ${row.presetValue} ${row.outputUnit}` : ""}, not judged`
                              : <span className="font-mono text-violet-300">= {row.formula} (not judged)</span>}
                        </td>
                        <td className="px-3 py-1">
                          <div className="h-7 rounded-md border border-dashed border-zinc-700 bg-zinc-950/50 flex items-center px-2 text-zinc-600">
                            {row.rowKind === "check" ? "Pass / Fail" : row.rowKind === "calc" ? "worked out" : row.outputUnit}
                          </div>
                        </td>
                      </tr>
                    );
                  }
                  const tol = evaluateToleranceFormula(row.toleranceSpec, row.outputNominal, row.fullScale, row.outputUnit);
                  const lim = tol.error ? null : toleranceLimits(row.outputNominal, tol.value, row.resolution, row.toleranceDirection);
                  return (
                    <tr key={row.id} className="align-top">
                      <td className="px-3 py-1.5 font-mono text-zinc-500">{n}</td>
                      <td className="px-3 py-1.5 text-zinc-100">
                        {row.parameter}
                        {row.rowKind === "calc" && <span className="ml-1.5 font-mono text-violet-300">= {row.formula}</span>}
                        {row.instructions && (
                          <span className="flex items-start gap-1 text-zinc-400 mt-0.5">
                            <Info className="w-3 h-3 mt-px shrink-0 text-indigo-400" /> {row.instructions}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono text-zinc-300 whitespace-nowrap">
                        {row.inputNominal} {row.inputUnit}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono text-zinc-100 whitespace-nowrap">
                        {row.outputNominal} {row.outputUnit}
                      </td>
                      {lim ? (
                        <>
                          <td className="px-3 py-1.5 text-right font-mono text-emerald-300 whitespace-nowrap">{lim.lowText}</td>
                          <td className="px-3 py-1.5 text-right font-mono text-emerald-300 whitespace-nowrap">{lim.highText}</td>
                        </>
                      ) : (
                        <td colSpan={2} className="px-3 py-1.5 text-right text-rose-400">
                          Spec can't be read
                        </td>
                      )}
                      <td className="px-3 py-1">
                        <div className="h-7 rounded-md border border-dashed border-zinc-700 bg-zinc-950/50 flex items-center px-2 text-zinc-600">
                          {row.outputUnit}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  );
}
