import { useState } from "react";
import { createPortal } from "react-dom";
import { Download, Printer } from "lucide-react";
import { CalibrationRecord } from "../types/metrology";
import { useDb } from "../data/hooks";
import { useFileUrl } from "../data/files";
import { AttachmentLink } from "./ui/FilePicker";
import { buildCertificatePdf, certFileName, certificateModel, saveBlob } from "../utils/certificate";
import { notify } from "../utils/notify";

/**
 * One calibration certificate (D7 step 5, G2 step 9, D9, D10). What it shows is worked out in
 * utils/certificate.ts, shared with the PDF, so screen, print and PDF always match.
 *
 * - MU per point when the record was finalized with Uncertainty on and the switch is still on.
 * - PoC and the Warning / Needs review flags when PoC was on then and is on now (D9: switching it
 *   off hides them on reprints without deleting them).
 * - "Traceable to NIST" when at least one standard had ISO/IEC 17025 on its own last cal, as saved
 *   on each point; other points get an asterisk and a footnote.
 * - A contractor's calibration shows who did it, under which accreditations, and their cert file.
 *
 * Print: a copy of the certificate is placed at the top of the page (outside the app's scrolling
 * panels) so it prints across as many pages as it needs. Save as PDF writes a real PDF file.
 */
export function CertificateView({ record }: { record: CalibrationRecord }) {
  const db = useDb();
  const m = certificateModel(db, record);
  const [saving, setSaving] = useState(false);
  const certFile = db.attachments.find((a) => a.id === m.certFileId);

  const savePdf = async () => {
    setSaving(true);
    try {
      const blob = await buildCertificatePdf(m);
      await saveBlob(certFileName(m), blob);
    } catch (e) {
      notify.error(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-end gap-2 print:hidden">
        <span className="text-[0.75rem] text-zinc-500 mr-auto">Print uses the system dialog. Save as PDF writes the file directly.</span>
        <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
          <Printer className="w-3.5 h-3.5" /> Print
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={savePdf}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" /> {saving ? "Saving…" : "Save as PDF"}
        </button>
      </div>
      <CertificateDoc m={m} certFile={certFile} />
      {createPortal(
        <div className="print-root" aria-hidden>
          <CertificateDoc m={m} certFile={certFile} printing />
        </div>,
        document.body
      )}
    </div>
  );
}

function CertificateDoc({
  m,
  certFile,
  printing,
}: {
  m: ReturnType<typeof certificateModel>;
  certFile?: ReturnType<typeof useDb>["attachments"][number];
  printing?: boolean;
}) {
  const record = m.record;
  const fd = m.date;
  const logo = useFileUrl(m.logoId);
  const row = "flex justify-between gap-3 border-b border-neutral-200 py-1";
  return (
      <div className={`bg-white text-neutral-900 font-sans text-xs space-y-6 ${printing ? "cert-print" : "rounded-xl p-8 shadow-xl"}`}>
        <div className="flex items-start justify-between gap-6 border-b-2 border-neutral-900 pb-4">
          <div className="flex items-center gap-4 min-w-0">
            {logo && <img src={logo} alt="" className="h-12 max-w-40 object-contain" />}
            <div className="min-w-0">
              <p className="text-[0.6875rem] font-mono uppercase tracking-widest text-neutral-500">{m.companyName || "Company name not set (Settings)"}</p>
              {m.companyAddress && <p className="text-[0.6875rem] text-neutral-500">{m.companyAddress}</p>}
              <h2 className="text-lg font-bold tracking-tight text-neutral-950 mt-0.5">CERTIFICATE OF CALIBRATION</h2>
            </div>
          </div>
          <div className="text-right font-mono shrink-0">
            <div className="font-bold text-neutral-950">{record.certNumber}</div>
            <div className="text-neutral-600">Calibrated {fd(record.date)}</div>
            {record.sealed ? (
              <div className="text-neutral-600">Sealed after calibration: the calibration period starts when the seal is broken</div>
            ) : (
              record.nextDueDate && <div className="text-neutral-600">Next due {fd(record.nextDueDate)}</div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-6">
          <div className="space-y-0.5">
            <h3 className="font-bold uppercase text-[0.6875rem] tracking-wider text-neutral-500 pb-1">Item calibrated</h3>
            {(
              [
                ["Asset ID", <span className="font-mono font-semibold">{record.assetId}</span>],
                ["Description", <span className="font-medium text-right">{record.assetName}</span>],
                ["Make / model", record.assetModel],
                ["Serial", <span className="font-mono">{record.serial || "—"}</span>],
                ...(record.procedureSnapshot ? [["Procedure", <span className="font-mono">{record.procedureSnapshot}</span>]] : []),
                ...(m.templateText ? [["Data sheet", <span className="text-right">{m.templateText}</span>]] : []),
              ] as [string, React.ReactNode][]
            ).map(([k, v]) => (
              <div key={k} className={row}>
                <span className="text-neutral-600">{k}</span>
                {v}
              </div>
            ))}
          </div>
          <div className="space-y-0.5">
            <h3 className="font-bold uppercase text-[0.6875rem] tracking-wider text-neutral-500 pb-1">Result</h3>
            <div className={row}>
              <span className="text-neutral-600">As found</span>
              <span className={`font-medium ${record.asFoundStatus === "Out of Tolerance" ? "text-rose-700" : ""}`}>{record.asFoundStatus ?? "—"}</span>
            </div>
            <div className={row}>
              <span className="text-neutral-600">As left</span>
              <span className={`font-semibold ${record.overallStatus === "Fail" ? "text-rose-700" : ""}`}>{record.overallStatus}</span>
            </div>
            <div className={row}>
              <span className="text-neutral-600">Calibrated by</span>
              <span className="text-right">{m.calibratedBy}</span>
            </div>
            {m.contractorName && (
              <div className={row}>
                <span className="text-neutral-600">Their certificate</span>
                <span className="font-mono">{record.certNumber}</span>
              </div>
            )}
            <div className={row}>
              <span className="text-neutral-600">Conditions</span>
              <span className="font-mono text-right">
                {record.tempC.toFixed(1)} °C, {record.humidityPct.toFixed(0)} % RH
                {record.conditionsEnd && ` → ${record.conditionsEnd.tempC.toFixed(1)} °C, ${record.conditionsEnd.humidityPct.toFixed(0)} % RH`}
              </span>
            </div>
          </div>
        </div>

        {m.standards.length > 0 && (
          <div className="space-y-1">
            <h3 className="font-bold uppercase text-[0.6875rem] tracking-wider text-neutral-500">Standards used</h3>
            <table className="w-full border border-neutral-300">
              <thead className="bg-neutral-100 text-left">
                <tr>
                  <th className="px-2 py-1 font-semibold">Standard</th>
                  <th className="px-2 py-1 font-semibold">Its certificate</th>
                  <th className="px-2 py-1 font-semibold">Due</th>
                  <th className="px-2 py-1 font-semibold">ISO/IEC 17025</th>
                </tr>
              </thead>
              <tbody>
                {m.standards.map((st) => (
                  <tr key={st.id} className="border-t border-neutral-200">
                    <td className="px-2 py-1">
                      <span className="font-mono">{st.id}</span> {st.name}
                    </td>
                    <td className="px-2 py-1 font-mono">{st.cert || "—"}</td>
                    <td className="px-2 py-1 font-mono">{st.due ? fd(st.due) : "—"}</td>
                    <td className="px-2 py-1">{st.has17025 ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {m.rows.length > 0 ? (
          <div className="space-y-1">
            <h3 className="font-bold uppercase text-[0.6875rem] tracking-wider text-neutral-500">
              Measurements{m.showMu && " (uncertainty at k = 2, about 95% confidence)"}
            </h3>
            <table className="w-full border border-neutral-300 text-[0.75rem]">
              <thead className="bg-neutral-100">
                <tr>
                  <th className="px-2 py-1 text-left font-semibold">Point</th>
                  <th className="px-2 py-1 text-right font-semibold">Nominal</th>
                  <th className="px-2 py-1 text-right font-semibold">Limits</th>
                  <th className="px-2 py-1 text-right font-semibold">As found</th>
                  <th className="px-2 py-1 text-right font-semibold">As left</th>
                  {m.showMu && <th className="px-2 py-1 text-right font-semibold">Uncertainty</th>}
                  {m.showPoc && <th className="px-2 py-1 text-right font-semibold">PoC</th>}
                </tr>
              </thead>
              <tbody>
                {m.rows.map((r, i) =>
                  r.section !== undefined ? (
                    <tr key={`h-${i}`} className="bg-neutral-50 border-t border-neutral-300">
                      <td colSpan={7} className="px-2 py-1 font-semibold">
                        {r.section}
                      </td>
                    </tr>
                  ) : (
                    <tr key={r.id} className="border-t border-neutral-200">
                      <td className="px-2 py-1">{r.point}</td>
                      <td className="px-2 py-1 text-right font-mono">{r.nominal}</td>
                      <td className="px-2 py-1 text-right font-mono">{r.limits}</td>
                      <td className={`px-2 py-1 text-right font-mono ${r.asFoundFail ? "text-rose-700 font-semibold" : ""}`}>{r.asFound}</td>
                      <td className={`px-2 py-1 text-right font-mono font-semibold ${r.asLeftFail ? "text-rose-700" : ""}`}>{r.asLeft}</td>
                      {m.showMu && <td className="px-2 py-1 text-right font-mono">{r.mu}</td>}
                      {m.showPoc && (
                        <td className={`px-2 py-1 text-right font-mono ${r.flag === "Needs review" ? "text-orange-700 font-semibold" : r.flag ? "text-amber-700" : ""}`}>{r.poc}</td>
                      )}
                    </tr>
                  )
                )}
              </tbody>
            </table>
            {m.showPoc && <p className="text-[0.6875rem] text-neutral-500">PoC: probability the reading is in tolerance. W = below the warning level, R = below the review level.</p>}
          </div>
        ) : (
          <div className="p-3 border border-neutral-300 rounded space-y-1">
            <p>
              Calibrated by {m.calibratedBy}
              {m.accreditations.length ? ` under ${m.accreditations.join(", ")}` : ""}. The measurement data are on their certificate{certFile ? ":" : "."}
            </p>
            {certFile && !printing && <AttachmentLink attachment={certFile} />}
            {certFile && printing && <p className="font-mono">{certFile.fileName}</p>}
          </div>
        )}

        {record.notes && (
          <div className="space-y-1">
            <h3 className="font-bold uppercase text-[0.6875rem] tracking-wider text-neutral-500">Notes</h3>
            <p className="whitespace-pre-wrap">{record.notes}</p>
          </div>
        )}

        <div className="cert-foot pt-4 border-t border-neutral-300 flex items-end justify-between gap-6">
          <div className="text-[0.6875rem] text-neutral-600 max-w-md space-y-0.5">
            {m.nistPrints && <p>Measurements are traceable to NIST through standards calibrated under ISO/IEC 17025.</p>}
            {m.anyAsterisk && <p>* Not traceable through a 17025-accredited standard.</p>}
            {record.needsReview && <p className="text-orange-700 font-semibold">Needs review: one or more readings are close to a limit.</p>}
            {m.reviewedText && <p>{m.reviewedText}</p>}
          </div>
          <div className="text-right shrink-0">
            <div className="font-mono font-bold text-neutral-900 border-b border-neutral-400 pb-0.5 px-4">/s/ {record.technician}</div>
            <div className="text-[0.6875rem] text-neutral-500 mt-1">Calibrated by</div>
          </div>
        </div>
      </div>
  );
}
