import React from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Gauge,
  Thermometer,
  Droplets,
  ArrowUpRight,
} from "lucide-react";
import { CalibrationAsset, CalibrationRecord } from "../types/metrology";
import { StatusBadge } from "../components/StatusBadge";

interface Props {
  assets: CalibrationAsset[];
  records: CalibrationRecord[];
  onSelectAsset: (asset: CalibrationAsset) => void;
  onStartCalibration: (assetId: string) => void;
}

export function OverviewPage({
  assets,
  records,
  onSelectAsset,
  onStartCalibration,
}: Props) {
  const inTol = assets.filter((a) => a.status === "In Tolerance").length;
  const dueSoon = assets.filter((a) => a.status === "Due Soon").length;
  const oot = assets.filter((a) => a.status === "Out of Tolerance").length;
  const complianceRate = assets.length
    ? ((inTol / assets.length) * 100).toFixed(1)
    : "0.0";

  const priorityQueue = assets.filter((a) => a.status !== "In Tolerance");

  return (
    <div className="space-y-6">
      {/* Lab Environmental Telemetry Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 rounded-xl bg-zinc-900/50 border border-zinc-800/80 text-xs">
        <div className="flex items-center gap-2 text-zinc-300">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span className="font-medium">Primary Standards Bay Telemetry</span>
          <span className="text-zinc-500">• ISO/IEC 17025 §6.3 Compliant</span>
        </div>
        <div className="flex items-center gap-6 font-mono text-zinc-300">
          <span className="inline-flex items-center gap-1.5">
            <Thermometer className="w-3.5 h-3.5 text-indigo-400" />
            23.02 °C <span className="text-zinc-500">(±0.5 °C)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Droplets className="w-3.5 h-3.5 text-indigo-400" />
            44.6 %RH <span className="text-zinc-500">(30–55%)</span>
          </span>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between text-zinc-400 text-xs">
            <span>Total Controlled Assets</span>
            <Gauge className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="text-2xl font-mono font-semibold text-zinc-100">{assets.length}</div>
          <p className="text-[11px] text-zinc-500">100% NIST / PTB traceable</p>
        </div>

        <div className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between text-zinc-400 text-xs">
            <span>In-Tolerance Compliance</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-mono font-semibold text-emerald-400">
            {complianceRate}%
          </div>
          <p className="text-[11px] text-zinc-500">{inTol} assets verified active</p>
        </div>

        <div className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between text-zinc-400 text-xs">
            <span>Due Within 30 Days</span>
            <Clock className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-2xl font-mono font-semibold text-amber-400">{dueSoon}</div>
          <p className="text-[11px] text-zinc-500">Scheduled for bench intake</p>
        </div>

        <div className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between text-zinc-400 text-xs">
            <span>Open OOT Investigations</span>
            <AlertTriangle className="w-4 h-4 text-rose-400" />
          </div>
          <div className="text-2xl font-mono font-semibold text-rose-400">{oot}</div>
          <p className="text-[11px] text-zinc-500">Quarantined pending adjustment</p>
        </div>
      </div>

      {/* Two-Column Action Queue & Recent Certificates */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 rounded-xl bg-zinc-900/40 border border-zinc-800/80 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Action Required — Due Soon & Out of Tolerance
            </h2>
            <span className="text-[11px] font-mono text-zinc-500">
              {priorityQueue.length} items
            </span>
          </div>
          <div className="divide-y divide-zinc-800/60">
            {priorityQueue.map((asset) => (
              <div
                key={asset.id}
                onClick={() => onSelectAsset(asset)}
                className="px-4 py-3.5 flex items-center justify-between hover:bg-zinc-800/30 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3.5">
                  <span className="font-mono text-xs text-indigo-400">{asset.id}</span>
                  <div>
                    <p className="text-xs font-medium text-zinc-100">{asset.name}</p>
                    <p className="text-[11px] text-zinc-500">
                      {asset.manufacturer} {asset.model} • Due {asset.dueDate}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <StatusBadge status={asset.status} />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartCalibration(asset.id);
                    }}
                    className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/25 cursor-pointer"
                  >
                    Calibrate
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl bg-zinc-900/40 border border-zinc-800/80 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300">
              Recent Calibration Runs
            </h2>
            <Activity className="w-3.5 h-3.5 text-zinc-500" />
          </div>
          <div className="divide-y divide-zinc-800/60">
            {records.slice(0, 4).map((rec) => (
              <div key={rec.recordId} className="px-4 py-3 space-y-1 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-indigo-400">{rec.certNumber}</span>
                  <span className="font-mono text-[11px] text-zinc-500">{rec.date}</span>
                </div>
                <p className="text-zinc-200 font-medium truncate">{rec.assetName}</p>
                <div className="flex items-center justify-between text-[11px] text-zinc-500">
                  <span>Tech: {rec.technician}</span>
                  <span
                    className={
                      rec.overallStatus === "Fail"
                        ? "text-rose-400 font-mono"
                        : "text-emerald-400 font-mono"
                    }
                  >
                    {rec.overallStatus}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}