import { useBusy } from "../hooks/useBusy";
import { useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FileUp, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select } from "./ui/Field";
import { useConfirm } from "./ui/Confirm";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { checkImportRows, guessMapping, IMPORT_FIELDS } from "../utils/assetImport";
import { downloadCsv, parseCsv, toCsv } from "../utils/csv";
import { withToast } from "../utils/notify";

/**
 * Import assets from a CSV (G4), in three steps:
 *  1. pick the file
 *  2. match its columns to the app's fields (guessed from the header names)
 *  3. a dry run: every row is checked and shown as Ready or Needs fix before anything is saved.
 * Ready rows go in together, all or nothing. Problem rows can be downloaded to fix and re-import.
 */
export function ImportAssetsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const db = useDb();
  const confirm = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [header, setHeader] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [readError, setReadError] = useState<string | null>(null);
  const [saving, whileBusy] = useBusy();

  const firstType = db.taxonomy[0];
  const [fallbackSubtype, setFallbackSubtype] = useState(firstType?.subtypes[0]?.id ?? "");
  const fallbackTypeId = db.taxonomy.find((t) => t.subtypes.some((s) => s.id === fallbackSubtype))?.id ?? "";

  const checked = useMemo(
    () =>
      header.length
        ? checkImportRows(db, rows, mapping, { typeId: fallbackTypeId, subtypeId: fallbackSubtype })
        : [],
    [db, rows, mapping, header.length, fallbackTypeId, fallbackSubtype]
  );
  const ready = checked.filter((r) => r.state === "Ready");
  const problems = checked.filter((r) => r.state === "Needs fix");
  const missingRequired = IMPORT_FIELDS.filter((f) => f.required && (mapping[f.key] ?? -1) < 0);

  const reset = () => {
    setFileName("");
    setHeader([]);
    setRows([]);
    setMapping({});
    setReadError(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const close = async () => {
    if (header.length && !(await confirm({ title: "Cancel this import?", message: "Nothing has been imported yet.", confirmLabel: "Cancel import", cancelLabel: "Keep going" }))) return;
    reset();
    onClose();
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setReadError(null);
    try {
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2) throw new Error("The file needs a header row and at least one data row.");
      setFileName(file.name);
      setHeader(parsed[0]);
      setRows(parsed.slice(1));
      setMapping(guessMapping(parsed[0]));
    } catch (err) {
      setReadError(err instanceof Error ? err.message : String(err));
    }
  };

  const runImport = () =>
    whileBusy(async () => {
      if (!ready.length || saving) return;
      await withToast(
        api.importAssets(
          ready.map((r) => r.row!),
          { fileName, skipped: problems.length }
        ),
        `Imported ${ready.length} asset${ready.length === 1 ? "" : "s"}${problems.length ? `, skipped ${problems.length}` : ""}`
      );
      reset();
      onClose();
    });

  const downloadProblems = () =>
    downloadCsv(
      `${fileName.replace(/\.csv$/i, "")}_problems.csv`,
      toCsv([...header, "Problems"], problems.map((r) => [...r.cells, r.problems.join("; ")]))
    );

  return (
    <Modal open={open} onRequestClose={() => void close()} size="lg" labelledBy="import-title">
      <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between">
        <div>
          <span className="text-[0.75rem] font-mono uppercase text-indigo-400">Import assets from CSV</span>
          <h2 id="import-title" className="text-base font-semibold text-zinc-100">
            {fileName || "Choose a file"}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void close()}
          className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
        {/* 1. File */}
        {!header.length && (
          <div className="rounded-xl border border-dashed border-zinc-700 p-8 text-center space-y-3">
            <FileUp className="w-6 h-6 mx-auto text-indigo-400" />
            <p className="text-zinc-300">
              A CSV with a header row. Save from Excel as "CSV UTF-8". An export from this app can be
              edited and imported back.
            </p>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void onFile(e.target.files?.[0])}
              className="mx-auto block text-zinc-300 file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-indigo-600 file:text-white file:cursor-pointer"
            />
            {readError && <p className="text-rose-400">{readError}</p>}
          </div>
        )}

        {header.length > 0 && (
          <>
            {/* 2. Column matching */}
            <section className="space-y-2">
              <h3 className="font-semibold text-zinc-200">Match the columns</h3>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {IMPORT_FIELDS.map((f) => (
                  <Field key={f.key} label={f.label} required={f.required}>
                    <Select
                      value={String(mapping[f.key] ?? -1)}
                      invalid={f.required && (mapping[f.key] ?? -1) < 0}
                      onChange={(e) => setMapping((m) => ({ ...m, [f.key]: Number(e.target.value) }))}
                    >
                      <option value="-1">— not in file —</option>
                      {header.map((h, i) => (
                        <option key={i} value={i}>
                          {h || `Column ${i + 1}`}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ))}
                {(mapping.subtype ?? -1) < 0 && (
                  <Field label="Sub-discipline for every row" hint="The file has no Sub-discipline column.">
                    <Select value={fallbackSubtype} onChange={(e) => setFallbackSubtype(e.target.value)}>
                      {db.taxonomy.map((t) => (
                        <optgroup key={t.id} label={t.name}>
                          {t.subtypes.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </Select>
                  </Field>
                )}
              </div>
            </section>

            {/* 3. Dry run */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-zinc-200">
                  Check: <span className="text-emerald-400">{ready.length} ready</span>
                  {problems.length > 0 && <span className="text-amber-400"> · {problems.length} need a fix</span>}
                </h3>
                {problems.length > 0 && (
                  <button
                    type="button"
                    onClick={downloadProblems}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-zinc-300 hover:bg-zinc-800 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Download problem rows
                  </button>
                )}
              </div>
              {missingRequired.length > 0 && (
                <p className="text-amber-400">Match {missingRequired.map((f) => f.label).join(", ")} to continue.</p>
              )}
              <div className="rounded-lg border border-zinc-800 overflow-hidden">
                <div className="max-h-72 overflow-y-auto divide-y divide-zinc-800/70">
                  {checked.map((r) => (
                    <div key={r.line} className="grid grid-cols-12 gap-2 px-3 py-1.5 items-start">
                      <div className="col-span-1 font-mono text-zinc-500">#{r.line}</div>
                      <div className="col-span-2 font-mono text-indigo-400 truncate">
                        {r.row?.asset.id ?? (mapping.id >= 0 ? r.cells[mapping.id] : "")}
                      </div>
                      <div className="col-span-3 text-zinc-200 truncate">
                        {r.row?.asset.name ?? (mapping.name >= 0 ? r.cells[mapping.name] : "")}
                      </div>
                      <div className="col-span-6">
                        {r.state === "Ready" ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Ready
                            {r.notes.length > 0 && <span className="text-zinc-500"> · {r.notes.join(" · ")}</span>}
                          </span>
                        ) : (
                          <span className="inline-flex items-start gap-1 text-amber-300">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" /> {r.problems.join(" · ")}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </>
        )}
      </div>

      <div className="px-6 py-4 border-t border-zinc-800/80 flex items-center justify-between text-xs">
        <span className="text-zinc-500">
          Nothing is saved until you import. Ready rows go in together; if one fails, none do.
        </span>
        <div className="flex gap-2">
          {header.length > 0 && (
            <button
              type="button"
              onClick={reset}
              className="px-3.5 py-2 rounded-lg text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              Choose another file
            </button>
          )}
          <button
            type="button"
            disabled={!ready.length || missingRequired.length > 0 || saving}
            onClick={() => void runImport()}
            className="px-4 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
          >
            Import {ready.length} asset{ready.length === 1 ? "" : "s"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
