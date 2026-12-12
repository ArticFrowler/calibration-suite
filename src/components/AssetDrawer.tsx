import React from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  FileCheck2,
  Play,
  MapPin,
  CalendarClock,
  Building2,
  Wrench,
  X,
} from "lucide-react";
import {
  CalibrationAsset,
  EquipmentType,
  Organization,
} from "../types/metrology";
import { StatusBadge } from "./StatusBadge";

interface Props {
  asset: CalibrationAsset | null;
  organizations: Organization[];
  taxonomy: EquipmentType[];
  onClose: () => void;
  onStartCalibration: (assetId: string) => void;
  onViewCertificate: (assetId: string) => void;
  onAssignContractor: (assetId: string, contractorId: string | undefined) => void;
}

export function AssetDrawer({
  asset,
  organizations,
  taxonomy,
  onClose,
  onStartCalibration,
  onViewCertificate,
  onAssignContractor,
}: Props) {
  if (!asset) return null;

  const customer = organizations.find((o) => o.id === asset.ownerCustomerId);
  const location = customer?.locations.find((l) => l.id === asset.locationId);
  const contractors = organizations.filter((o) => o.kind === "Contractor");
  const eqType = taxonomy.find((t) => t.id === asset.typeId);
  const eqSubtype = eqType?.subtypes.find((s) => s.id === asset.subtypeId);

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="fixed inset-0 bg-black/50 backdrop-blur-[1px] z-40"
      />
      <motion.aside
        initial={{ x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={{ type: "spring", stiffness: 360, damping: 34 }}
        className="fixed top-11 right-0 bottom-0 w-96 bg-zinc-900 border-l border-zinc-800 p-6 z-50 flex flex-col justify-between shadow-2xl overflow-y-auto"
      >
        <div className="space-y-5">
          <div className="flex items-start justify-between">
            <div>
              <span className="text-xs font-mono text-indigo-400">{asset.id}</span>
              <h2 className="text-base font-semibold text-zinc-100 mt-0.5">{asset.name}</h2>
              <p className="text-xs text-zinc-400">
                {asset.manufacturer} {asset.model}
              </p>
            </div>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center justify-between">
            <StatusBadge status={asset.status} />
            <span className="text-[11px] font-mono text-zinc-400 bg-zinc-950 px-2.5 py-1 rounded-md border border-zinc-800">
              {eqSubtype?.name || "Instrument"}
            </span>
          </div>

          {/* Ownership & Contractor Custody */}
          <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800/90 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-zinc-400 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-indigo-400" /> Owner
              </span>
              <span className="font-medium text-zinc-100">
                {customer?.name || asset.ownerCustomerId}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-indigo-400" /> Site
              </span>
              <span className="text-zinc-200">{location?.label || asset.locationId}</span>
            </div>
            <div className="pt-2 border-t border-zinc-800/80 space-y-1.5">
              <label className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                <Wrench className="w-3.5 h-3.5 text-amber-400" /> Contractor Assignment
              </label>
              <select
                value={asset.assignedContractorId || ""}
                onChange={(e) =>
                  onAssignContractor(asset.id, e.target.value || undefined)
                }
                className="w-full h-8 px-2.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
              >
                <option value="">In-House Lab (No Subcontractor)</option>
                {contractors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.accountCode})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2.5 pt-3 border-t border-zinc-800/80 text-xs">
            <div className="flex justify-between">
              <span className="text-zinc-400">Serial Number</span>
              <span className="font-mono text-zinc-200">{asset.serial}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">Expanded Uncertainty (k=2)</span>
              <span className="font-mono text-indigo-300">{asset.uncertainty}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">Last Calibrated</span>
              <span className="font-mono text-zinc-200">{asset.lastCal}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">Calibration Due</span>
              <span className="font-mono text-zinc-200">{asset.dueDate}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-zinc-400 flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5 text-zinc-500" /> Interval
              </span>
              <span className="font-mono text-zinc-200">{asset.intervalMonths} Months</span>
            </div>
          </div>
        </div>

        <div className="space-y-2.5 pt-4">
          <motion.button
            whileTap={{ scale: 0.98 }}
            onClick={() => {
              const id = asset.id;
              onClose();
              onStartCalibration(id);
            }}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            Run Subtype Calibration Sheet
          </motion.button>
          <motion.button
            whileTap={{ scale: 0.98 }}
            onClick={() => {
              const id = asset.id;
              onClose();
              onViewCertificate(id);
            }}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700/70 cursor-pointer"
          >
            <FileCheck2 className="w-4 h-4 text-indigo-400" />
            Open ISO 17025 Certificate
          </motion.button>
        </div>
      </motion.aside>
    </AnimatePresence>
  );
}