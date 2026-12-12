import React, { useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Plus,
  Trash2,
  FileText,
  Building2,
  Wrench,
  DollarSign,
  Calendar,
  Save,
} from "lucide-react";
import {
  AssetDocument,
  CalibrationAsset,
  EquipmentType,
  Organization,
} from "../types/metrology";
import { DynamicFieldInput } from "./DynamicFieldInput";

interface Props {
  isOpen: boolean;
  organizations: Organization[];
  taxonomy: EquipmentType[];
  dynamicOptions?: {
    departments: string[];
    owners: string[];
    locations: string[];
  };
  onLearnOption?: (
    category: "departments" | "owners" | "locations",
    value: string
  ) => void;
  onClose: () => void;
  onSaveAsset: (asset: CalibrationAsset) => void;
}

export function NewAssetModal({
  isOpen,
  organizations,
  taxonomy,
  dynamicOptions = { departments: [], owners: [], locations: [] },
  onLearnOption,
  onClose,
  onSaveAsset,
}: Props) {
  const customers = organizations.filter((o) => o.kind === "Customer");
  const contractors = organizations.filter((o) => o.kind === "Contractor");

  const [assetId, setAssetId] = useState(`CAL-${Math.floor(1200 + Math.random() * 800)}`);
  const [department, setDepartment] = useState("");
  const [toolOwner, setToolOwner] = useState("");
  const [location, setLocation] = useState("");
  const [name, setName] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [model, setModel] = useState("");
  const [serial, setSerial] = useState("");
  const [typeId, setTypeId] = useState(taxonomy[0]?.id || "");
  const [subtypeId, setSubtypeId] = useState(taxonomy[0]?.subtypes[0]?.id || "");
  const [ownerCustomerId] = useState(customers[0]?.id || "");
  const [locationId] = useState(customers[0]?.locations[0]?.id || "");
  const [intervalMonths, setIntervalMonths] = useState(12);
  const [dueDate, setDueDate] = useState("2027-12-12");

  // Calibration Provider (Internal vs External)
  const [provider, setProvider] = useState<"Internal" | "External">("Internal");
  const [contractorId, setContractorId] = useState(contractors[0]?.id || "");
  const [externalDueDate, setExternalDueDate] = useState("2027-01-30");
  const [estimatedCost, setEstimatedCost] = useState("450");

  // Attached Documents
  const [documents, setDocuments] = useState<AssetDocument[]>([]);
  const [newDocName, setNewDocName] = useState("");
  const [newDocType, setNewDocType] = useState<AssetDocument["docType"]>("Manual");

  const selectedType = taxonomy.find((t) => t.id === typeId);

  const handleAddDoc = () => {
    if (!newDocName.trim()) return;
    setDocuments((prev) => [
      ...prev,
      {
        id: `DOC-${Date.now()}`,
        name: newDocName.trim(),
        docType: newDocType,
        addedAt: "2026-12-12",
      },
    ]);
    setNewDocName("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !model.trim()) return;

    const newAsset: CalibrationAsset = {
      id: assetId.trim(),
      name: name.trim(),
      manufacturer: manufacturer.trim() || "Generic",
      model: model.trim(),
      serial: serial.trim() || "N/A",
      department: department.trim() || "General",
      toolOwner: toolOwner.trim() || "Unassigned",
      location: location.trim() || "Lab Bench",
      typeId,
      subtypeId,
      ownerCustomerId,
      locationId,
      calibrationProvider: provider,
      assignedContractorId: provider === "External" ? contractorId : undefined,
      externalDueDate: provider === "External" ? externalDueDate : undefined,
      estimatedCost: provider === "External" ? parseFloat(estimatedCost) || 0 : undefined,
      documents,
      lastCal: "2026-12-12",
      dueDate,
      intervalMonths,
      status: "In Tolerance",
      uncertainty: "Per Sheet",
      technician: "A. Mercer",
    };

    onSaveAsset(newAsset);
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
            className="fixed inset-6 max-w-4xl mx-auto my-auto h-fit max-h-[88vh] bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl z-50 flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between">
              <div>
                <span className="text-[11px] font-mono uppercase text-indigo-400">
                  Equipment Registry • ISO/IEC 17025 §6.4
                </span>
                <h2 className="text-base font-semibold text-zinc-100">
                  Register New Calibration Asset
                </h2>
              </div>
              <button
                onClick={onClose}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
              {/* Primary Instrument Identification */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <label className="text-zinc-400">Asset Tag ID *</label>
                  <input
                    required
                    type="text"
                    value={assetId}
                    onChange={(e) => setAssetId(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-indigo-300 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="md:col-span-3 space-y-1.5">
                  <label className="text-zinc-400">Instrument Description *</label>
                  <input
                    required
                    type="text"
                    placeholder="e.g., Digital Pressure Gauge (0–500 psi)"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label className="text-zinc-400">Manufacturer / Make *</label>
                  <input
                    required
                    type="text"
                    placeholder="e.g., Fluke, Keysight"
                    value={manufacturer}
                    onChange={(e) => setManufacturer(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-zinc-400">Model Number *</label>
                  <input
                    required
                    type="text"
                    placeholder="e.g., 3458A"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-zinc-400">Serial Number *</label>
                  <input
                    required
                    type="text"
                    placeholder="e.g., MY59011284"
                    value={serial}
                    onChange={(e) => setSerial(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Taxonomy */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-zinc-800/80">
                <div className="space-y-1.5">
                  <label className="text-zinc-400">Equipment Type</label>
                  <select
                    value={typeId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setTypeId(nextId);
                      const firstSub = taxonomy.find((t) => t.id === nextId)?.subtypes[0];
                      if (firstSub) setSubtypeId(firstSub.id);
                    }}
                    className="w-full h-9 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
                  >
                    {taxonomy.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-zinc-400">Subtype (Determines Sheet)</label>
                  <select
                    value={subtypeId}
                    onChange={(e) => setSubtypeId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
                  >
                    {selectedType?.subtypes.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Department, Tool Owner & Location using DynamicFieldInput */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-zinc-800/80">
                <DynamicFieldInput
                  label="Department *"
                  required
                  value={department}
                  onChange={setDepartment}
                  suggestions={dynamicOptions.departments}
                  onRecordValue={(v) => onLearnOption?.("departments", v)}
                  placeholder="e.g., Dimensional Inspection"
                />
                <DynamicFieldInput
                  label="Tool Owner *"
                  required
                  value={toolOwner}
                  onChange={setToolOwner}
                  suggestions={dynamicOptions.owners}
                  onRecordValue={(v) => onLearnOption?.("owners", v)}
                  placeholder="e.g., Marcus Holloway"
                />
                <DynamicFieldInput
                  label="Location *"
                  required
                  value={location}
                  onChange={setLocation}
                  suggestions={dynamicOptions.locations}
                  onRecordValue={(v) => onLearnOption?.("locations", v)}
                  placeholder="e.g., Inspection Bay D-01"
                />
              </div>

              {/* Calibration Responsibility: Internal vs External */}
              <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800/90 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-indigo-400" />
                    Calibration Execution & Custody
                  </span>

                  <div className="flex items-center gap-1 bg-zinc-900 p-1 rounded-lg border border-zinc-800">
                    {(["Internal", "External"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setProvider(mode)}
                        className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                          provider === mode
                            ? "bg-indigo-600 text-white"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {mode} Lab
                      </button>
                    ))}
                  </div>
                </div>

                {provider === "Internal" ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                    <div className="space-y-1">
                      <label className="text-zinc-400">Calibration Interval (Months)</label>
                      <input
                        type="number"
                        value={intervalMonths}
                        onChange={(e) => setIntervalMonths(parseInt(e.target.value, 10) || 12)}
                        className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-100"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-zinc-400">Next Calibration Due Date</label>
                      <input
                        type="date"
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                        className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-100"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
                    <div className="space-y-1">
                      <label className="text-zinc-400 flex items-center gap-1">
                        <Building2 className="w-3 h-3 text-amber-400" /> External Contractor *
                      </label>
                      <select
                        value={contractorId}
                        onChange={(e) => setContractorId(e.target.value)}
                        className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-100"
                      >
                        {contractors.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.accountCode})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-zinc-400 flex items-center gap-1">
                        <Calendar className="w-3 h-3 text-amber-400" /> Scheduled Return / Due Date
                      </label>
                      <input
                        type="date"
                        value={externalDueDate}
                        onChange={(e) => {
                          setExternalDueDate(e.target.value);
                          setDueDate(e.target.value);
                        }}
                        className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-100"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-zinc-400 flex items-center gap-1">
                        <DollarSign className="w-3 h-3 text-emerald-400" /> Rough Subcontract Cost (USD)
                      </label>
                      <input
                        type="number"
                        step="any"
                        value={estimatedCost}
                        onChange={(e) => setEstimatedCost(e.target.value)}
                        className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-emerald-300"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Associated Documents (Manuals, Prior Certs, Datasheets) */}
              <div className="space-y-2.5 pt-2 border-t border-zinc-800/80">
                <label className="font-semibold text-zinc-200 flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-indigo-400" />
                  Attached Manuals, Datasheets & Prior Certificates ({documents.length})
                </label>

                <div className="flex gap-2">
                  <select
                    value={newDocType}
                    onChange={(e) => setNewDocType(e.target.value as AssetDocument["docType"])}
                    className="w-36 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200"
                  >
                    <option value="Manual">Manual</option>
                    <option value="Datasheet">Datasheet</option>
                    <option value="Previous Cert">Previous Cert</option>
                    <option value="SOP">SOP</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Document filename or path (e.g., Fluke_729_Service_Manual.pdf)"
                    value={newDocName}
                    onChange={(e) => setNewDocName(e.target.value)}
                    className="flex-1 h-8 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={handleAddDoc}
                    className="inline-flex items-center gap-1 px-3 h-8 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Attach
                  </button>
                </div>

                {documents.length > 0 && (
                  <div className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 bg-zinc-950/60">
                    {documents.map((doc) => (
                      <div key={doc.id} className="px-3 py-2 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-zinc-800 font-mono text-[10px] text-indigo-300">
                            {doc.docType}
                          </span>
                          <span className="font-mono text-zinc-200">{doc.name}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setDocuments((prev) => prev.filter((d) => d.id !== doc.id))
                          }
                          className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-4 border-t border-zinc-800/80 flex justify-end gap-2.5">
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
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Asset to Inventory
                </motion.button>
              </div>
            </form>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}