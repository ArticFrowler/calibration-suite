import React, { useState, useEffect } from "react";
import { Award, Download, Printer, ShieldCheck, CheckCircle2 } from "lucide-react";
import { CalibrationRecord } from "../types/metrology";

interface Props {
  records: CalibrationRecord[];
  selectedCertNumber?: string | null;
}

export function CertificatesPage({ records, selectedCertNumber }: Props) {
  const [activeCert, setActiveCert] = useState<string>(
    selectedCertNumber || records[0]?.certNumber || ""
  );
  const [exportToast, setExportToast] = useState(false);

  useEffect(() => {
    if (selectedCertNumber) {
      setActiveCert(selectedCertNumber);
    }
  }, [selectedCertNumber]);

  const currentRecord =
    records.find((r) => r.certNumber === activeCert) || records[0];

  const triggerMockExport = () => {
    setExportToast(true);
    setTimeout(() => setExportToast(false), 2600);
  };

  if (!currentRecord) return null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Selector List */}
      <div className="lg:col-span-4 space-y-2">
        <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400 px-1">
          Issued Certificates ({records.length})
        </div>
        <div className="space-y-2">
          {records.map((rec) => {
            const isSelected = rec.certNumber === currentRecord.certNumber;
            return (
              <button
                key={rec.certNumber}
                onClick={() => setActiveCert(rec.certNumber)}
                className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer ${
                  isSelected
                    ? "bg-indigo-500/10 border-indigo-500/40"
                    : "bg-zinc-900/40 border-zinc-800/80 hover:bg-zinc-800/40"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-medium text-indigo-400">
                    {rec.certNumber}
                  </span>
                  <span className="font-mono text-[11px] text-zinc-500">{rec.date}</span>
                </div>
                <p className="text-xs font-medium text-zinc-100 mt-1">{rec.assetName}</p>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  {rec.assetModel} • SN: {rec.serial}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Typst Document Sheet Preview */}
      <div className="lg:col-span-8 space-y-3">
        <div className="flex items-center justify-between bg-zinc-900/60 border border-zinc-800/80 rounded-xl px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs text-zinc-300">
            <Award className="w-4 h-4 text-indigo-400" />
            <span>Typst PDF Render Preview</span>
            <span className="text-zinc-500 font-mono text-[11px]">• A4 Portrait</span>
          </div>
          <div className="flex items-center gap-2">
            {exportToast && (
              <span className="inline-flex items-center gap-1 text-xs text-emerald-400 font-mono mr-2">
                <CheckCircle2 className="w-3.5 h-3.5" /> Queued for Typst CLI
              </span>
            )}
            <button
              onClick={triggerMockExport}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Print
            </button>
            <button
              onClick={triggerMockExport}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Export PDF
            </button>
          </div>
        </div>

        {/* Simulated Crisp Paper Certificate */}
        <div className="rounded-xl bg-zinc-100 text-zinc-900 p-8 shadow-xl space-y-6 font-sans">
          <div className="flex items-start justify-between border-b-2 border-zinc-900 pb-4">
            <div>
              <p className="text-[10px] font-mono uppercase tracking-widest text-zinc-500">
                CALIBRALAB METROLOGY SERVICES • ACCREDITED LAB #4829.01
              </p>
              <h2 className="text-lg font-bold tracking-tight text-zinc-950 mt-0.5">
                CERTIFICATE OF CALIBRATION
              </h2>
              <p className="text-xs text-zinc-600">
                Issued in accordance with ISO/IEC 17025:2017
              </p>
            </div>
            <div className="text-right font-mono text-xs">
              <div className="font-bold text-zinc-950">{currentRecord.certNumber}</div>
              <div className="text-zinc-600">Cal Date: {currentRecord.date}</div>
              <div className="text-zinc-600">Page 1 of 1</div>
            </div>
          </div>

          {/* UUT & Traceability Grid */}
          <div className="grid grid-cols-2 gap-6 text-xs">
            <div className="space-y-1.5">
              <h3 className="font-bold uppercase text-[10px] tracking-wider text-zinc-500">
                Unit Under Test (UUT)
              </h3>
              <div className="flex justify-between border-b border-zinc-200 py-1">
                <span className="text-zinc-600">Asset ID:</span>
                <span className="font-mono font-semibold">{currentRecord.assetId}</span>
              </div>
              <div className="flex justify-between border-b border-zinc-200 py-1">
                <span className="text-zinc-600">Description:</span>
                <span className="font-medium">{currentRecord.assetName}</span>
              </div>
              <div className="flex justify-between border-b border-zinc-200 py-1">
                <span className="text-zinc-600">Model / Serial:</span>
                <span className="font-mono">
                  {currentRecord.assetModel} / {currentRecord.serial}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <h3 className="font-bold uppercase text-[10px] tracking-wider text-zinc-500">
                Environment & Traceability
              </h3>
              <div className="flex justify-between border-b border-zinc-200 py-1">
                <span className="text-zinc-600">Reference Standard:</span>
                <span className="font-medium">{currentRecord.standardUsed}</span>
              </div>
              <div className="flex justify-between border-b border-zinc-200 py-1">
                <span className="text-zinc-600">Traceability No.:</span>
                <span className="font-mono">{currentRecord.standardCert}</span>
              </div>
              <div className="flex justify-between border-b border-zinc-200 py-1">
                <span className="text-zinc-600">Ambient Conditions:</span>
                <span className="font-mono">
                  {currentRecord.tempC.toFixed(2)} °C / {currentRecord.humidityPct.toFixed(1)} %RH
                </span>
              </div>
            </div>
          </div>

          {/* Results Matrix */}
          <div className="space-y-2">
            <h3 className="font-bold uppercase text-[10px] tracking-wider text-zinc-500">
              Calibration Measurements (Coverage Factor k = 2, ~95% Confidence)
            </h3>
            <div className="border border-zinc-300 rounded overflow-hidden">
              <div className="grid grid-cols-12 bg-zinc-200 px-3 py-1.5 text-[11px] font-bold text-zinc-800">
                <div className="col-span-4">Parameter</div>
                <div className="col-span-2 text-right">Nominal</div>
                <div className="col-span-2 text-right">Tolerance</div>
                <div className="col-span-2 text-right">As Left</div>
                <div className="col-span-2 text-right">Uncertainty</div>
              </div>
              <div className="divide-y divide-zinc-200 text-[11px]">
                {currentRecord.testPoints.map((pt) => (
                  <div key={pt.id} className="grid grid-cols-12 px-3 py-1.5">
                    <div className="col-span-4 font-medium">{pt.parameter}</div>
                    <div className="col-span-2 text-right font-mono">
                      {pt.nominal} {pt.unit}
                    </div>
                    <div className="col-span-2 text-right font-mono">
                      ±{pt.tolerancePlusMinus}
                    </div>
                    <div className="col-span-2 text-right font-mono font-semibold">
                      {pt.asLeft} {pt.unit}
                    </div>
                    <div className="col-span-2 text-right font-mono">
                      ±{pt.expandedUncertainty}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Sign-off Block */}
          <div className="pt-4 border-t border-zinc-300 flex items-end justify-between text-xs">
            <div className="space-y-1 max-w-md text-[11px] text-zinc-600">
              <p className="font-semibold text-zinc-800 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                Statement of Traceability
              </p>
              <p>
                Measurements are traceable to the International System of Units (SI) through
                national metrology institutes (NIST / PTB).
              </p>
            </div>
            <div className="text-right">
              <div className="font-mono text-xs font-bold text-zinc-900 border-b border-zinc-400 pb-0.5 px-4">
                /s/ {currentRecord.technician}
              </div>
              <div className="text-[10px] text-zinc-500 mt-1">Authorized Metrologist</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}