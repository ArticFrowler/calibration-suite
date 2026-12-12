import React, { useState, useMemo, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Play,
  Lock,
  Unlock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ShieldCheck,
  Save,
  Info,
  Clock,
} from "lucide-react";
import {
  CalibrationAsset,
  CalibrationRecord,
  CalibrationSheetTemplate,
  TestPoint,
} from "../types/metrology";
import { evaluateToleranceFormula } from "../utils/metrologyMath";
import { DynamicFieldInput } from "./DynamicFieldInput";

interface Props {
  isOpen: boolean;
  assets: CalibrationAsset[];
  templates: CalibrationSheetTemplate[];
  preselectedAssetId?: string;
  sessionOperatorName: string;
  onChangeSessionOperatorName: (name: string) => void;
  onClose: () => void;
  onSaveRecord: (
    record: CalibrationRecord,
    updatedStatus: "In Tolerance" | "Out of Tolerance",
    bulkEditSummary?: {
      editedCount: number;
      technician: string;
      startTime: string;
      endTime: string;
      durationSec: number;
    }
  ) => void;
}

export function NewCalibrationModal({
  isOpen,
  assets,
  templates,
  preselectedAssetId,
  sessionOperatorName,
  onChangeSessionOperatorName,
  onClose,
  onSaveRecord,
}: Props) {
  const [selectedAssetId, setSelectedAssetId] = useState<string>(
    preselectedAssetId || assets[0]?.id || ""
  );
  const [referenceAssetId, setReferenceAssetId] = useState<string>(assets[0]?.id || "");

  // Required operator name persisted for the window session
  const [operatorName, setOperatorName] = useState<string>(sessionOperatorName || "");
  const [learnedOperators, setLearnedOperators] = useState<string[]>([
    "A. Mercer",
    "K. Chen",
  ]);
  const [learnedCerts, setLearnedCerts] = useState<string[]>([
    "NIST-88421-A",
    "NIST-90114-T",
  ]);

  const [standardCert, setStandardCert] = useState("NIST-88421-A");
  const [tempC, setTempC] = useState("23.04");
  const [humidityPct, setHumidityPct] = useState("44.2");

  // Start / Lock / Timing / Bulk Edit Tracking
  const [isStarted, setIsStarted] = useState(false);
  const [startTimeStr, setStartTimeStr] = useState<string>("");
  const [startTimestampMs, setStartTimestampMs] = useState<number>(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [editedRowIds, setEditedRowIds] = useState<Set<string>>(new Set());

  const [points, setPoints] = useState<TestPoint[]>([]);

  const activeAsset = useMemo(
    () => assets.find((a) => a.id === selectedAssetId) || assets[0],
    [assets, selectedAssetId]
  );

  const requiresUncertainty =
    activeAsset?.calibrationLevel === "Accredited (Uncertainty Req.)";

  const canStart =
    operatorName.trim().length > 0 && referenceAssetId.trim().length > 0;

  useEffect(() => {
    if (isOpen) {
      setOperatorName(sessionOperatorName || "");
      setIsStarted(false);
      setStartTimeStr("");
      setStartTimestampMs(0);
      setElapsedSeconds(0);
      setEditedRowIds(new Set());
      if (preselectedAssetId) {
        setSelectedAssetId(preselectedAssetId);
      }
    }
  }, [isOpen, preselectedAssetId, sessionOperatorName]);

  useEffect(() => {
    if (!referenceAssetId && assets[0]?.id) {
      setReferenceAssetId(assets[0].id);
    }
  }, [assets, referenceAssetId]);

  useEffect(() => {
    if (!isStarted) return;
    const timer = setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [isStarted]);

  useEffect(() => {
    if (!activeAsset) return;
    const matchedTemplate = templates.find((t) => t.subtypeId === activeAsset.subtypeId);
    const defaultRef = referenceAssetId || assets[0]?.id || "";
    if (matchedTemplate) {
      const flattened: TestPoint[] = [];
      matchedTemplate.sections.forEach((sec) => {
        sec.rows.forEach((row) => {
          const tolEval = evaluateToleranceFormula(
            row.toleranceSpec,
            row.outputNominal,
            row.fullScale
          );
          flattened.push({
            id: row.id,
            sectionName: sec.functionName,
            rowKind: row.rowKind,
            parameter: row.parameter,
            nominal: row.outputNominal,
            unit: row.outputUnit,
            tolerancePlusMinus: tolEval.value,
            toleranceSpec: row.toleranceSpec,
            referenceAssetId: defaultRef,
            asFound: row.rowKind === "datapoint" ? String(row.outputNominal) : "",
            asLeft: row.rowKind === "datapoint" ? String(row.outputNominal) : "",
            expandedUncertainty: 0.001,
            userUncertainty: "",
            instructions: row.instructions,
          });
        });
      });
      setPoints(flattened);
    }
  }, [activeAsset, templates, assets, referenceAssetId]);

  const handleOperatorInputChange = (val: string) => {
    setOperatorName(val);
    onChangeSessionOperatorName(val);
  };

  const handleRecordOperator = (val: string) => {
    const clean = val.trim();
    if (!clean) return;
    setOperatorName(clean);
    onChangeSessionOperatorName(clean);
    setLearnedOperators((prev) => Array.from(new Set([...prev, clean])));
  };

  const handleStartCalibration = () => {
    if (!canStart) return;
    const cleanOperator = operatorName.trim();
    handleRecordOperator(cleanOperator);

    const now = new Date();
    setStartTimeStr(now.toTimeString().slice(0, 8));
    setStartTimestampMs(now.getTime());
    setElapsedSeconds(0);
    setEditedRowIds(new Set());
    setIsStarted(true);
  };

  const updatePoint = (id: string, field: keyof TestPoint, value: string | number) => {
    if (!isStarted) return;
    setEditedRowIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setPoints((prev) =>
      prev.map((pt) => (pt.id === id ? { ...pt, [field]: value } : pt))
    );
  };

  const evaluatePoint = (pt: TestPoint) => {
    if (pt.rowKind === "label") return { state: "LABEL" as const };
    const val = parseFloat(pt.asLeft !== "" ? pt.asLeft : pt.asFound);
    if (Number.isNaN(val)) return { state: "PENDING" as const };

    const absErr = Math.abs(val - pt.nominal);
    const activeTol = pt.toleranceSpec
      ? evaluateToleranceFormula(pt.toleranceSpec, pt.nominal, pt.nominal || 100).value
      : pt.tolerancePlusMinus;

    const uNum = requiresUncertainty
      ? parseFloat((pt.userUncertainty || "").replace(/[^\d.]/g, "")) || 0
      : 0;
    const guardbandLimit = Math.max(0, activeTol - uNum);

    if (absErr > activeTol) return { state: "FAIL" as const };
    if (requiresUncertainty && absErr > guardbandLimit) return { state: "GUARDBAND" as const };
    return { state: "PASS" as const };
  };

  const summary = useMemo(() => {
    let passCount = 0;
    let failCount = 0;
    let guardbandCount = 0;
    points.forEach((pt) => {
      const res = evaluatePoint(pt);
      if (res.state === "PASS") passCount++;
      if (res.state === "FAIL") failCount++;
      if (res.state === "GUARDBAND") guardbandCount++;
    });
    return { passCount, failCount, guardbandCount };
  }, [points, requiresUncertainty]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAsset || !isStarted || !operatorName.trim()) return;

    const cleanOperator = operatorName.trim();
    handleRecordOperator(cleanOperator);
    if (standardCert.trim()) {
      setLearnedCerts((prev) => Array.from(new Set([...prev, standardCert.trim()])));
    }

    const endNow = new Date();
    const endTimeStr = endNow.toTimeString().slice(0, 8);
    const finalDuration =
      startTimestampMs > 0
        ? Math.max(1, Math.round((endNow.getTime() - startTimestampMs) / 1000))
        : elapsedSeconds;

    const refAssetObj = assets.find((a) => a.id === referenceAssetId);
    const dataRows = points.filter((p) => p.rowKind !== "label");
    const hasFailure = summary.failCount > 0;
    const adjusted = dataRows.some((p) => p.asFound !== p.asLeft && p.asLeft !== "");

    const newRecord: CalibrationRecord = {
      recordId: `REC-2026-${Math.floor(1000 + Math.random() * 9000)}`,
      certNumber: `ISO17025-2026-${activeAsset.id.replace("CAL-", "")}`,
      assetId: activeAsset.id,
      assetName: activeAsset.name,
      assetModel: `${activeAsset.manufacturer} ${activeAsset.model}`,
      serial: activeAsset.serial,
      date: "2026-12-12",
      technician: cleanOperator,
      standardUsed: refAssetObj
        ? `${refAssetObj.id} (${refAssetObj.manufacturer} ${refAssetObj.model})`
        : "Lab Reference Standard",
      standardCert: standardCert.trim(),
      tempC: parseFloat(tempC) || 23.0,
      humidityPct: parseFloat(humidityPct) || 45.0,
      durationSeconds: finalDuration,
      overallStatus: hasFailure ? "Fail" : adjusted ? "Adjusted & Pass" : "Pass",
      testPoints: dataRows,
    };

    onSaveRecord(newRecord, hasFailure ? "Out of Tolerance" : "In Tolerance", {
      editedCount: editedRowIds.size,
      technician: cleanOperator,
      startTime: startTimeStr || "00:00:00",
      endTime: endTimeStr,
      durationSec: finalDuration,
    });
    onClose();
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/70 backdrop-blur-xs z-40"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
            className="fixed inset-5 max-w-6xl mx-auto my-auto h-fit max-h-[90vh] bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl z-50 flex flex-col overflow-hidden"
          >
            {/* Header with Start Button & Lock Indicator */}
            <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between bg-zinc-900/90">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 font-mono text-[11px]">
                    {activeAsset?.calibrationLevel || "CALIBRATION RUN"}
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs font-mono text-zinc-400">
                    <Clock className="w-3.5 h-3.5 text-indigo-400" />
                    {elapsedSeconds}s
                  </span>
                  {isStarted ? (
                    <span className="inline-flex items-center gap-1 text-xs font-mono text-emerald-400">
                      <Unlock className="w-3.5 h-3.5" /> UNLOCKED ({operatorName.trim()})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-mono text-amber-400">
                      <Lock className="w-3.5 h-3.5" />{" "}
                      {operatorName.trim()
                        ? "READY TO START"
                        : "ENTER OPERATOR NAME TO START"}
                    </span>
                  )}
                </div>
                <h2 className="text-base font-semibold text-zinc-100 mt-1">
                  Calibration Data Sheet
                </h2>
              </div>

              <div className="flex items-center gap-2">
                {!isStarted && (
                  <button
                    type="button"
                    onClick={handleStartCalibration}
                    disabled={!canStart}
                    title={
                      !operatorName.trim()
                        ? "Enter your name before starting calibration"
                        : undefined
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" /> Start Calibration
                  </button>
                )}
                <button
                  onClick={onClose}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
              {/* Required Operator Name + Unit + Reference Asset + Cert */}
              <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
                <DynamicFieldInput
                  label="Operator Name * (Required)"
                  required
                  value={operatorName}
                  onChange={handleOperatorInputChange}
                  suggestions={learnedOperators}
                  onRecordValue={handleRecordOperator}
                  placeholder="Enter operator name..."
                />

                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-zinc-400">
                    Unit Under Test
                  </label>
                  <select
                    value={selectedAssetId}
                    onChange={(e) => setSelectedAssetId(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                  >
                    {assets.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.id} — {asset.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-amber-300">
                    Reference Lab Asset *
                  </label>
                  <select
                    value={referenceAssetId}
                    onChange={(e) => setReferenceAssetId(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-amber-500/40 text-zinc-100"
                  >
                    <option value="">-- Select Lab Asset --</option>
                    {assets.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.id} ({asset.manufacturer} {asset.model})
                      </option>
                    ))}
                  </select>
                </div>

                <DynamicFieldInput
                  label="Cert / Traceability Ref"
                  value={standardCert}
                  onChange={setStandardCert}
                  suggestions={learnedCerts}
                  onRecordValue={(val) =>
                    setLearnedCerts((prev) => Array.from(new Set([...prev, val])))
                  }
                  placeholder="NIST-88421-A"
                  className="font-mono text-indigo-300"
                />

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-zinc-400">
                      Temp (°C)
                    </label>
                    <input
                      type="text"
                      value={tempC}
                      onChange={(e) => setTempC(e.target.value)}
                      className="w-full h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-200"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-zinc-400">
                      RH (%)
                    </label>
                    <input
                      type="text"
                      value={humidityPct}
                      onChange={(e) => setHumidityPct(e.target.value)}
                      className="w-full h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-200"
                    />
                  </div>
                </div>
              </div>

              {/* Test Points Matrix */}
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 overflow-hidden">
                <div className="grid grid-cols-12 gap-2 px-3 py-2.5 bg-zinc-900/90 border-b border-zinc-800 text-[11px] font-medium text-zinc-400">
                  <div className="col-span-3">Parameter</div>
                  <div className="col-span-1 text-right">Nominal</div>
                  <div className="col-span-2">Point Asset</div>
                  <div className="col-span-2 text-right">As Found</div>
                  <div className="col-span-2 text-right">As Left</div>
                  <div className="col-span-1">
                    {requiresUncertainty ? "Uncertainty" : "Uncert. N/A"}
                  </div>
                  <div className="col-span-1 text-right">Result</div>
                </div>

                <div className="divide-y divide-zinc-800/70">
                  {points.map((pt) => {
                    if (pt.rowKind === "label") {
                      return (
                        <div
                          key={pt.id}
                          className="px-3 py-2 bg-amber-500/10 text-amber-300 text-[11px] font-mono flex items-center gap-2"
                        >
                          <Info className="w-3.5 h-3.5 shrink-0" />
                          {pt.parameter}
                        </div>
                      );
                    }

                    const evaluation = evaluatePoint(pt);

                    return (
                      <div
                        key={pt.id}
                        className="grid grid-cols-12 gap-2 px-3 py-2 items-center hover:bg-zinc-900/40"
                      >
                        <div className="col-span-3 flex items-center gap-1.5">
                          <span className="text-zinc-200 truncate">{pt.parameter}</span>
                          {pt.instructions && (
                            <span title={pt.instructions} className="text-indigo-400 shrink-0">
                              <Info className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>

                        <div className="col-span-1 text-right font-mono text-zinc-300">
                          {pt.nominal} {pt.unit}
                        </div>

                        <div className="col-span-2">
                          <select
                            disabled={!isStarted}
                            value={pt.referenceAssetId || referenceAssetId}
                            onChange={(e) =>
                              updatePoint(pt.id, "referenceAssetId", e.target.value)
                            }
                            className="w-full h-7 px-1.5 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-200 disabled:opacity-40"
                          >
                            {assets.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.id} ({a.model})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="col-span-2">
                          <input
                            type="text"
                            disabled={!isStarted}
                            value={pt.asFound}
                            onChange={(e) => {
                              const val = e.target.value;
                              updatePoint(pt.id, "asFound", val);
                              updatePoint(pt.id, "asLeft", val);
                            }}
                            className="w-full h-7 text-right font-mono bg-zinc-900 border border-zinc-800 rounded px-2 text-zinc-100 disabled:opacity-40"
                          />
                        </div>

                        <div className="col-span-2">
                          <input
                            type="text"
                            disabled={!isStarted}
                            value={pt.asLeft}
                            onChange={(e) => updatePoint(pt.id, "asLeft", e.target.value)}
                            className="w-full h-7 text-right font-mono bg-zinc-900 border border-zinc-800 rounded px-2 text-indigo-300 disabled:opacity-40"
                          />
                        </div>

                        <div className="col-span-1">
                          {requiresUncertainty ? (
                            <input
                              type="text"
                              disabled={!isStarted}
                              placeholder="±0.001"
                              value={pt.userUncertainty || ""}
                              onChange={(e) =>
                                updatePoint(pt.id, "userUncertainty", e.target.value)
                              }
                              className="w-full h-7 px-1.5 font-mono bg-zinc-900 border border-zinc-800 rounded text-indigo-300 disabled:opacity-40"
                            />
                          ) : (
                            <span className="text-[11px] font-mono text-zinc-600">—</span>
                          )}
                        </div>

                        <div className="col-span-1 flex justify-end">
                          {evaluation.state === "PASS" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono bg-emerald-500/15 text-emerald-400">
                              <CheckCircle2 className="w-3 h-3" /> PASS
                            </span>
                          )}
                          {evaluation.state === "GUARDBAND" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono bg-amber-500/15 text-amber-400">
                              <AlertTriangle className="w-3 h-3" /> GB
                            </span>
                          )}
                          {evaluation.state === "FAIL" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-mono bg-rose-500/15 text-rose-400">
                              <XCircle className="w-3 h-3" /> OOT
                            </span>
                          )}
                          {evaluation.state === "PENDING" && (
                            <span className="text-[11px] font-mono text-zinc-600">—</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Footer */}
              <div className="pt-4 border-t border-zinc-800/80 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5 text-zinc-400">
                    <ShieldCheck className="w-4 h-4 text-indigo-400" />
                    Edited rows in bulk log:{" "}
                    <strong className="font-mono text-indigo-300">{editedRowIds.size}</strong>
                  </span>
                  <span className="font-mono text-emerald-400">{summary.passCount} Pass</span>
                  <span className="font-mono text-rose-400">{summary.failCount} Fail</span>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <motion.button
                    whileTap={{ scale: 0.97 }}
                    type="submit"
                    disabled={!isStarted || !operatorName.trim()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Finalize Calibration
                  </motion.button>
                </div>
              </div>
            </form>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}