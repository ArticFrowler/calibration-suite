import { useState, useMemo } from "react";
import { Search, Award, Calendar, CheckCircle2, XCircle, ChevronRight } from "lucide-react";
import {
  CalibrationAsset,
  CalibrationRecord,
  Contractor,
  EquipmentType,
} from "../types/metrology";

interface Props {
  assets: CalibrationAsset[];
  records: CalibrationRecord[];
  taxonomy: EquipmentType[];
  contractors: Contractor[];
  onOpenCertificate: (certNumber: string) => void;
}

export function CalRecordsPage({
  assets,
  records,
  taxonomy,
  contractors,
  onOpenCertificate,
}: Props) {
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [includeInLab, setIncludeInLab] = useState(true);
  const [includeContractor, setIncludeContractor] = useState(true);
  const [selectedStatuses, setSelectedStatuses] = useState<string[]>([]);

  const [leftSearch, setLeftSearch] = useState("");
  const [centerSearch, setCenterSearch] = useState("");
  const [activeRecordId, setActiveRecordId] = useState<string>(records[0]?.recordId || "");

  const toggleInArray = (arr: string[], val: string, setter: (v: string[]) => void) => {
    setter(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const uniqueModels = useMemo(
    () => Array.from(new Set(assets.map((a) => a.model))).sort(),
    [assets]
  );

  const filteredRecords = useMemo(() => {
    return records.filter((rec) => {
      const asset = assets.find((a) => a.id === rec.assetId);

      if (selectedTypes.length > 0) {
        if (!asset || !selectedTypes.includes(asset.typeId)) return false;
      }

      if (selectedModels.length > 0) {
        if (!asset || !selectedModels.includes(asset.model)) return false;
      }

      const isExternal = asset?.calibrationProvider === "External";
      if (isExternal && !includeContractor) return false;
      if (!isExternal && !includeInLab) return false;

      if (selectedStatuses.length > 0 && !selectedStatuses.includes(rec.overallStatus)) {
        return false;
      }

      if (leftSearch.trim()) {
        const q = leftSearch.toLowerCase();
        const matchesLeft =
          rec.assetId.toLowerCase().includes(q) ||
          rec.assetName.toLowerCase().includes(q) ||
          rec.assetModel.toLowerCase().includes(q) ||
          rec.technician.toLowerCase().includes(q);
        if (!matchesLeft) return false;
      }

      if (centerSearch.trim()) {
        const q = centerSearch.toLowerCase();
        const matchesCenter =
          rec.recordId.toLowerCase().includes(q) ||
          rec.certNumber.toLowerCase().includes(q) ||
          rec.standardUsed.toLowerCase().includes(q);
        if (!matchesCenter) return false;
      }

      return true;
    });
  }, [
    records,
    assets,
    selectedTypes,
    selectedModels,
    includeInLab,
    includeContractor,
    selectedStatuses,
    leftSearch,
    centerSearch,
  ]);

  const selectedRecord =
    filteredRecords.find((r) => r.recordId === activeRecordId) || filteredRecords[0];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
      {/* Left Pane: Multi-Checkbox Filters + Left Search */}
      <div className="lg:col-span-4 p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-4">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search unit, model, tech..."
            value={leftSearch}
            onChange={(e) => setLeftSearch(e.target.value)}
            className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
          />
        </div>

        {/* Lab Source Checkboxes */}
        <div className="space-y-1.5 pt-2 border-t border-zinc-800/70">
          <span className="font-semibold text-zinc-300 block">Execution Source</span>
          <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeInLab}
              onChange={(e) => setIncludeInLab(e.target.checked)}
              className="rounded accent-indigo-500"
            />
            In Lab ({contractors.length > 0 ? "Internal" : "Lab"})
          </label>
          <label className="flex items-center gap-2 text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeContractor}
              onChange={(e) => setIncludeContractor(e.target.checked)}
              className="rounded accent-indigo-500"
            />
            Contractor ({contractors.length} active)
          </label>
        </div>

        {/* Type Checkboxes */}
        <div className="space-y-1.5 pt-2 border-t border-zinc-800/70">
          <span className="font-semibold text-zinc-300 block">Equipment Type</span>
          {taxonomy.map((t) => (
            <label key={t.id} className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedTypes.includes(t.id)}
                onChange={() => toggleInArray(selectedTypes, t.id, setSelectedTypes)}
                className="rounded accent-indigo-500"
              />
              {t.name}
            </label>
          ))}
        </div>

        {/* Model Checkboxes */}
        <div className="space-y-1.5 pt-2 border-t border-zinc-800/70">
          <span className="font-semibold text-zinc-300 block">Model</span>
          {uniqueModels.map((m) => (
            <label key={m} className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedModels.includes(m)}
                onChange={() => toggleInArray(selectedModels, m, setSelectedModels)}
                className="rounded accent-indigo-500"
              />
              <span className="font-mono">{m}</span>
            </label>
          ))}
        </div>

        {/* Verdict Checkboxes */}
        <div className="space-y-1.5 pt-2 border-t border-zinc-800/70">
          <span className="font-semibold text-zinc-300 block">Calibration Result</span>
          {["Pass", "Adjusted & Pass", "Fail"].map((st) => (
            <label key={st} className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedStatuses.includes(st)}
                onChange={() => toggleInArray(selectedStatuses, st, setSelectedStatuses)}
                className="rounded accent-indigo-500"
              />
              {st}
            </label>
          ))}
        </div>
      </div>

      {/* Center Pane: Matching Records + Center Search */}
      <div className="lg:col-span-8 p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-4">
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-zinc-800/80">
          <span className="font-semibold text-zinc-200">
            Matching Calibration Records ({filteredRecords.length})
          </span>
          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search record ID, cert, standard..."
              value={centerSearch}
              onChange={(e) => setCenterSearch(e.target.value)}
              className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
            />
          </div>
        </div>

        <div className="space-y-2.5">
          {filteredRecords.map((rec) => {
            const isFail = rec.overallStatus === "Fail";
            const isActive = selectedRecord?.recordId === rec.recordId;
            return (
              <div
                key={rec.recordId}
                onClick={() => {
                  setActiveRecordId(rec.recordId);
                  onOpenCertificate(rec.certNumber);
                }}
                className={`p-3.5 rounded-xl border cursor-pointer flex items-center justify-between gap-4 group ${
                  isActive
                    ? "bg-indigo-500/10 border-indigo-500/40"
                    : "bg-zinc-950/70 border-zinc-800 hover:border-indigo-500/50"
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    {isFail ? (
                      <XCircle className="w-4 h-4 text-rose-400" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    )}
                    <span className="font-mono font-semibold text-indigo-400">
                      {rec.recordId}
                    </span>
                    <span className="font-mono text-zinc-200">
                      {rec.assetId} — {rec.assetName}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-mono ${
                        isFail
                          ? "bg-rose-500/15 text-rose-400"
                          : "bg-emerald-500/15 text-emerald-400"
                      }`}
                    >
                      {rec.overallStatus}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400">
                    Cert: <span className="font-mono">{rec.certNumber}</span> • Standard:{" "}
                    {rec.standardUsed} • Tech: {rec.technician}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <span className="inline-flex items-center gap-1 font-mono text-zinc-400">
                    <Calendar className="w-3.5 h-3.5 text-zinc-500" />
                    {rec.date}
                  </span>
                  <span className="inline-flex items-center gap-1 text-indigo-400 font-medium">
                    <Award className="w-3.5 h-3.5" /> Certificate
                    <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}