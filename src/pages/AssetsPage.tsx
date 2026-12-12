import { useState, useMemo } from "react";
import { Search, Wrench, FileText } from "lucide-react";
import { CalibrationAsset } from "../types/metrology";
import { StatusBadge } from "../components/StatusBadge";

interface Props {
  assets: CalibrationAsset[];
  onSelectAsset: (asset: CalibrationAsset) => void;
}

export function AssetsPage({ assets, onSelectAsset }: Props) {
  const [selectedDepartments, setSelectedDepartments] = useState<string[]>([]);
  const [selectedOwners, setSelectedOwners] = useState<string[]>([]);
  const [selectedLocations, setSelectedLocations] = useState<string[]>([]);
  const [selectedMonths, setSelectedMonths] = useState<string[]>([]);

  const [leftSearch, setLeftSearch] = useState("");
  const [centerSearch, setCenterSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string>(assets[0]?.id || "");

  const toggleInArray = (arr: string[], val: string, setter: (v: string[]) => void) => {
    setter(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const departments = useMemo(
    () => Array.from(new Set(assets.map((a) => a.department).filter(Boolean))).sort(),
    [assets]
  );
  const owners = useMemo(
    () => Array.from(new Set(assets.map((a) => a.toolOwner).filter(Boolean))).sort(),
    [assets]
  );
  const locations = useMemo(
    () => Array.from(new Set(assets.map((a) => a.location).filter(Boolean))).sort(),
    [assets]
  );
  const calMonths = useMemo(
    () =>
      Array.from(
        new Set(assets.map((a) => a.dueDate.slice(0, 7)).filter(Boolean))
      ).sort(),
    [assets]
  );

  const filteredAssets = useMemo(() => {
    return assets.filter((a) => {
      if (selectedDepartments.length > 0 && !selectedDepartments.includes(a.department))
        return false;
      if (selectedOwners.length > 0 && !selectedOwners.includes(a.toolOwner))
        return false;
      if (selectedLocations.length > 0 && !selectedLocations.includes(a.location))
        return false;
      if (selectedMonths.length > 0 && !selectedMonths.includes(a.dueDate.slice(0, 7)))
        return false;

      if (leftSearch.trim()) {
        const q = leftSearch.toLowerCase();
        const match =
          a.id.toLowerCase().includes(q) ||
          a.name.toLowerCase().includes(q) ||
          a.model.toLowerCase().includes(q) ||
          a.serial.toLowerCase().includes(q);
        if (!match) return false;
      }

      return true;
    });
  }, [
    assets,
    selectedDepartments,
    selectedOwners,
    selectedLocations,
    selectedMonths,
    leftSearch,
  ]);

  const activeAsset =
    filteredAssets.find((a) => a.id === selectedId) || filteredAssets[0];

  const filteredDocs = useMemo(() => {
    const docs = activeAsset?.documents || [];
    if (!centerSearch.trim()) return docs;
    const q = centerSearch.toLowerCase();
    return docs.filter(
      (d) =>
        d.name.toLowerCase().includes(q) || d.docType.toLowerCase().includes(q)
    );
  }, [activeAsset, centerSearch]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
      {/* Left Pane: Multi-Checkbox Filters + Search + Asset Cards */}
      <div className="lg:col-span-4 p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-4">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search ID, name, model, serial..."
            value={leftSearch}
            onChange={(e) => setLeftSearch(e.target.value)}
            className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
          />
        </div>

        {/* Department Checkboxes */}
        <div className="space-y-1 pt-2 border-t border-zinc-800/70">
          <span className="font-semibold text-zinc-300 block">Department</span>
          {departments.map((d) => (
            <label key={d} className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedDepartments.includes(d)}
                onChange={() => toggleInArray(selectedDepartments, d, setSelectedDepartments)}
                className="rounded accent-indigo-500"
              />
              {d}
            </label>
          ))}
        </div>

        {/* Tool Owner Checkboxes */}
        <div className="space-y-1 pt-2 border-t border-zinc-800/70">
          <span className="font-semibold text-zinc-300 block">Tool Owner</span>
          {owners.map((o) => (
            <label key={o} className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedOwners.includes(o)}
                onChange={() => toggleInArray(selectedOwners, o, setSelectedOwners)}
                className="rounded accent-indigo-500"
              />
              {o}
            </label>
          ))}
        </div>

        {/* Location Checkboxes */}
        <div className="space-y-1 pt-2 border-t border-zinc-800/70">
          <span className="font-semibold text-zinc-300 block">Location</span>
          {locations.map((l) => (
            <label key={l} className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedLocations.includes(l)}
                onChange={() => toggleInArray(selectedLocations, l, setSelectedLocations)}
                className="rounded accent-indigo-500"
              />
              {l}
            </label>
          ))}
        </div>

        {/* Cal Month Checkboxes */}
        <div className="space-y-1 pt-2 border-t border-zinc-800/70">
          <span className="font-semibold text-zinc-300 block">Cal Due Month</span>
          {calMonths.map((m) => (
            <label key={m} className="flex items-center gap-2 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedMonths.includes(m)}
                onChange={() => toggleInArray(selectedMonths, m, setSelectedMonths)}
                className="rounded accent-indigo-500"
              />
              <span className="font-mono">{m}</span>
            </label>
          ))}
        </div>

        {/* Filtered Unit List */}
        <div className="space-y-1.5 pt-2 border-t border-zinc-800/70">
          {filteredAssets.map((a) => {
            const selected = activeAsset?.id === a.id;
            return (
              <button
                key={a.id}
                onClick={() => setSelectedId(a.id)}
                className={`w-full text-left p-2.5 rounded-lg border cursor-pointer ${
                  selected
                    ? "bg-indigo-500/15 border-indigo-500/40"
                    : "bg-zinc-950/60 border-zinc-800/80 hover:bg-zinc-900"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-indigo-400">{a.id}</span>
                  <StatusBadge status={a.status} />
                </div>
                <p className="font-medium text-zinc-100 mt-0.5 truncate">{a.name}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Center Pane: Clicked Asset Detail + Center Search */}
      <div className="lg:col-span-8 p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-4">
        {activeAsset ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800/80">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-indigo-400">{activeAsset.id}</span>
                  <h2 className="text-sm font-semibold text-zinc-100">{activeAsset.name}</h2>
                </div>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  Dept: <strong className="text-zinc-200">{activeAsset.department}</strong> • Owner:{" "}
                  <strong className="text-zinc-200">{activeAsset.toolOwner}</strong> •{" "}
                  {activeAsset.location}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative w-52">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Search docs..."
                    value={centerSearch}
                    onChange={(e) => setCenterSearch(e.target.value)}
                    className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                  />
                </div>
                <button
                  onClick={() => onSelectAsset(activeAsset)}
                  className="inline-flex items-center gap-1 px-3 h-8 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
                >
                  <Wrench className="w-3 h-3 text-indigo-400" /> Inspect
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 p-3 rounded-lg bg-zinc-950/70 border border-zinc-800">
              <div>
                <span className="text-[11px] text-zinc-500 block">Department</span>
                <span className="text-zinc-200">{activeAsset.department}</span>
              </div>
              <div>
                <span className="text-[11px] text-zinc-500 block">Tool Owner</span>
                <span className="text-zinc-200">{activeAsset.toolOwner}</span>
              </div>
              <div>
                <span className="text-[11px] text-zinc-500 block">Calibration Level</span>
                <span className="text-indigo-300">{activeAsset.calibrationLevel || "Internal"}</span>
              </div>
              <div>
                <span className="text-[11px] text-zinc-500 block">Est. / Actual Cost</span>
                <span className="font-mono text-emerald-400">
                  ${activeAsset.estimatedCost ?? 0} / ${activeAsset.actualCost ?? 0}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <span className="font-semibold text-zinc-300 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-indigo-400" />
                Attached Documents ({filteredDocs.length})
              </span>
              {filteredDocs.length === 0 ? (
                <div className="p-4 rounded-lg bg-zinc-950/50 border border-zinc-800/70 text-zinc-500">
                  No documents attached.
                </div>
              ) : (
                <div className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 bg-zinc-950/60">
                  {filteredDocs.map((d) => (
                    <div key={d.id} className="px-3 py-2 flex items-center justify-between">
                      <span className="font-mono text-zinc-200">{d.name}</span>
                      <span className="px-2 py-0.5 rounded bg-zinc-800 font-mono text-[10px] text-indigo-300">
                        {d.docType}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}