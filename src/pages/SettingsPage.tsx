import React, { useState } from "react";
import { Database, FileCode2, Shield, Check } from "lucide-react";

export function SettingsPage() {
  const [labName, setLabName] = useState("CalibraLab Primary Metrology");
  const [accreditationId, setAccreditationId] = useState("ISO/IEC 17025 • Cert #4829.01");
  const [decisionRule, setDecisionRule] = useState("ILAC-G8:09/2019 (Binary Guardband)");
  const [saved, setSaved] = useState(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <form onSubmit={handleSave} className="max-w-3xl space-y-6">
      <div className="p-5 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-4">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-300">
          <Shield className="w-4 h-4 text-indigo-400" />
          Laboratory Accreditation & Decision Rules
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-1.5">
            <label className="text-zinc-400">Laboratory Organization Name</label>
            <input
              type="text"
              value={labName}
              onChange={(e) => setLabName(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-zinc-400">Accreditation Body & Certificate</label>
            <input
              type="text"
              value={accreditationId}
              onChange={(e) => setAccreditationId(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-100 focus:outline-none focus:border-indigo-500"
            />
          </div>
        </div>

        <div className="space-y-1.5 text-xs">
          <label className="text-zinc-400">Default Conformity Decision Rule</label>
          <select
            value={decisionRule}
            onChange={(e) => setDecisionRule(e.target.value)}
            className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
          >
            <option>ILAC-G8:09/2019 (Binary Guardband)</option>
            <option>Simple Acceptance (TUR ≥ 4:1)</option>
            <option>ASME B89.7.3.1 Guardbanded Acceptance</option>
          </select>
        </div>
      </div>

      <div className="p-5 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3 text-xs">
        <div className="flex items-center gap-2 font-semibold uppercase tracking-wider text-zinc-300">
          <Database className="w-4 h-4 text-indigo-400" />
          Tauri v2 Rust Backend Bridge (Ready for Wiring)
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-[11px]">
          <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-between">
            <span className="text-zinc-400">SQLx + SQLite Pool</span>
            <span className="text-amber-400">Mock State Active</span>
          </div>
          <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-between">
            <span className="text-zinc-400 flex items-center gap-1.5">
              <FileCode2 className="w-3.5 h-3.5 text-indigo-400" /> Typst Compiler
            </span>
            <span className="text-emerald-400">Template v0.13 Ready</span>
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
        >
          {saved ? <Check className="w-3.5 h-3.5" /> : null}
          {saved ? "Configuration Saved" : "Save Lab Settings"}
        </button>
      </div>
    </form>
  );
}