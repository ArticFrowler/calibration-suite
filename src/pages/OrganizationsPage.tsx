import { useState, useMemo, useEffect } from "react";
import { Search, Pencil } from "lucide-react";
import { CalibrationAsset, Organization } from "../types/metrology";
import { OrganizationModal } from "../components/OrganizationModal";

interface Props {
  organizations: Organization[];
  assets: CalibrationAsset[];
  onSaveOrganization: (org: Organization, isNew: boolean) => void;
  onSelectAsset: (asset: CalibrationAsset) => void;
  externalCreateTrigger?: boolean;
  onConsumeCreateTrigger?: () => void;
}

export function OrganizationsPage({
  organizations,
  assets,
  onSaveOrganization,
  onSelectAsset,
  externalCreateTrigger,
  onConsumeCreateTrigger,
}: Props) {
  const [leftSearch, setLeftSearch] = useState("");
  const [selectedContractorId, setSelectedContractorId] = useState<string>("");
  const [assetSearch, setAssetSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingContractor, setEditingContractor] = useState<Organization | null>(null);

  useEffect(() => {
    if (externalCreateTrigger) {
      setEditingContractor(null);
      setModalOpen(true);
      onConsumeCreateTrigger?.();
    }
  }, [externalCreateTrigger, onConsumeCreateTrigger]);

  const contractors = useMemo(() => {
    return organizations
      .filter((o) => o.kind === "Contractor" || !o.kind)
      .filter((c) => {
        if (!leftSearch.trim()) return true;
        const q = leftSearch.toLowerCase();
        return (
          c.name.toLowerCase().includes(q) ||
          c.accountCode.toLowerCase().includes(q)
        );
      });
  }, [organizations, leftSearch]);

  useEffect(() => {
    if (
      contractors.length > 0 &&
      !contractors.some((c) => c.id === selectedContractorId)
    ) {
      setSelectedContractorId(contractors[0].id);
    }
  }, [contractors, selectedContractorId]);

  const activeContractor =
    contractors.find((c) => c.id === selectedContractorId) || contractors[0];

  const calibratedAssets = useMemo(() => {
    if (!activeContractor) return [];
    return assets
      .filter((a) => a.assignedContractorId === activeContractor.id)
      .filter((a) => {
        if (!assetSearch.trim()) return true;
        const q = assetSearch.toLowerCase();
        return (
          a.id.toLowerCase().includes(q) ||
          a.name.toLowerCase().includes(q) ||
          a.model.toLowerCase().includes(q) ||
          a.serial.toLowerCase().includes(q)
        );
      });
  }, [assets, activeContractor, assetSearch]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 text-xs">
      {/* Left Pane: Contractors List */}
      <div className="lg:col-span-4 p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3 min-w-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search contractors..."
            value={leftSearch}
            onChange={(e) => setLeftSearch(e.target.value)}
            className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
          />
        </div>

        <div className="space-y-1.5">
          {contractors.length === 0 ? (
            <p className="text-zinc-500 py-4 text-center">No contractors found.</p>
          ) : (
            contractors.map((contractor) => {
              const isSelected = activeContractor?.id === contractor.id;
              const count = assets.filter(
                (a) => a.assignedContractorId === contractor.id
              ).length;
              return (
                <button
                  key={contractor.id}
                  onClick={() => setSelectedContractorId(contractor.id)}
                  className={`w-full text-left p-3 rounded-lg border cursor-pointer ${
                    isSelected
                      ? "bg-indigo-500/15 border-indigo-500/40"
                      : "bg-zinc-950/60 border-zinc-800/80 hover:bg-zinc-900"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-indigo-400">
                      {contractor.accountCode}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {count} {count === 1 ? "asset" : "assets"}
                    </span>
                  </div>
                  <p className="font-semibold text-zinc-100 mt-1 truncate">
                    {contractor.name}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Pane: Selected Contractor & Assets They Calibrate */}
      <div className="lg:col-span-8 p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-4 min-w-0">
        {activeContractor ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800/80">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100">
                  {activeContractor.name}
                </h2>
                <p className="text-[11px] text-zinc-400">
                  {activeContractor.accreditationOrTerms}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative w-56">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Filter calibrated assets..."
                    value={assetSearch}
                    onChange={(e) => setAssetSearch(e.target.value)}
                    className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                  />
                </div>
                <button
                  onClick={() => {
                    setEditingContractor(activeContractor);
                    setModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-3 h-8 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
                >
                  <Pencil className="w-3 h-3" /> Edit
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-300">
                  Assets Calibrated by {activeContractor.name} ({calibratedAssets.length})
                </span>
              </div>

              {calibratedAssets.length === 0 ? (
                <div className="p-4 rounded-lg bg-zinc-950/60 border border-zinc-800 text-zinc-500">
                  No assets currently assigned to this contractor.
                </div>
              ) : (
                <div className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 bg-zinc-950/60">
                  {calibratedAssets.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => onSelectAsset(a)}
                      className="w-full px-3 py-2.5 flex items-center justify-between gap-3 hover:bg-zinc-900 cursor-pointer text-left"
                    >
                      <div className="min-w-0">
                        <span className="font-mono text-indigo-400">
                          {a.id} — <span className="text-zinc-200">{a.name}</span>
                        </span>
                        <p className="text-[11px] text-zinc-500 truncate">
                          {a.manufacturer} {a.model} • S/N {a.serial} • Due {a.dueDate}
                        </p>
                      </div>
                      <span className="font-mono text-[11px] text-zinc-400 shrink-0">
                        {a.status}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="p-6 text-center text-zinc-500">
            Select or add a contractor to view their assigned calibration assets.
          </div>
        )}
      </div>

      <OrganizationModal
        isOpen={modalOpen}
        initialOrg={editingContractor}
        onClose={() => setModalOpen(false)}
        onSave={(org, isNew) => {
          onSaveOrganization(org, isNew);
          setSelectedContractorId(org.id);
        }}
      />
    </div>
  );
}