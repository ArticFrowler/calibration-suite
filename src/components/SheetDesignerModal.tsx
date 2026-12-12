import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Plus,
  Trash2,
  Wand2,
  FolderPlus,
  Tag,
  Lock,
  Info,
  Save,
  Layers,
} from "lucide-react";
import {
  CalibrationSheetTemplate,
  EquipmentType,
  SheetArchetype,
  SheetSection,
  TemplateRow,
} from "../types/metrology";
import { evaluateDerivedOutput, evaluateToleranceFormula } from "../utils/metrologyMath";

interface Props {
  isOpen: boolean;
  taxonomy: EquipmentType[];
  initialTemplate?: CalibrationSheetTemplate | null;
  defaultTypeId?: string;
  defaultSubtypeId?: string;
  onClose: () => void;
  onSaveTemplate: (tpl: CalibrationSheetTemplate, isNew: boolean) => void;
}

const ARCHETYPES: SheetArchetype[] = [
  "Dimensional",
  "Electrical / Multifunction",
  "Pressure / Pneumatic",
  "Mechanical / Torque",
  "RF & Microwave",
  "Temperature / RTD",
  "Generic Custom",
];

const ARCHETYPE_PRESETS: Record<
  SheetArchetype,
  { defaultFunction: string; inUnit: string; outUnit: string; tol: string; refUnit: string }
> = {
  Dimensional: {
    defaultFunction: "Dimensional & Pitch Verification",
    inUnit: "in",
    outUnit: "in",
    tol: "0.00005",
    refUnit: "Gage Block / Laser Micrometer",
  },
  "Electrical / Multifunction": {
    defaultFunction: "DC Voltage",
    inUnit: "V",
    outUnit: "V",
    tol: "0.1 + 2%rdg",
    refUnit: "Fluke 5730A",
  },
  "Pressure / Pneumatic": {
    defaultFunction: "Ascending Pneumatic Pressure",
    inUnit: "psi",
    outUnit: "mA",
    tol: "0.05 + 0.1%rdg",
    refUnit: "Fluke P3124-2 DWT",
  },
  "Mechanical / Torque": {
    defaultFunction: "Clockwise Static Torque",
    inUnit: "N·m",
    outUnit: "N·m",
    tol: "0.25%rdg",
    refUnit: "Morehouse Torque Arm",
  },
  "RF & Microwave": {
    defaultFunction: "CW RF Output Level",
    inUnit: "dBm",
    outUnit: "dBm",
    tol: "0.25",
    refUnit: "R&S NRP8S Power Sensor",
  },
  "Temperature / RTD": {
    defaultFunction: "Pt100 Immersion Bath Verification",
    inUnit: "°C",
    outUnit: "Ω",
    tol: "0.02 + 0.05%rdg",
    refUnit: "Fluke 1595A Super-Thermometer",
  },
  "Generic Custom": {
    defaultFunction: "Primary Measurement Function",
    inUnit: "units",
    outUnit: "units",
    tol: "0.1 + 1%rdg",
    refUnit: "Reference Standard",
  },
};

export function SheetDesignerModal({
  isOpen,
  taxonomy,
  initialTemplate,
  defaultTypeId,
  defaultSubtypeId,
  onClose,
  onSaveTemplate,
}: Props) {
  const [archetype, setArchetype] = useState<SheetArchetype>("Dimensional");
  const [name, setName] = useState("");
  const [typeId, setTypeId] = useState(defaultTypeId || taxonomy[0]?.id || "");
  const [subtypeId, setSubtypeId] = useState(
    defaultSubtypeId || taxonomy[0]?.subtypes[0]?.id || ""
  );
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [procedureRef, setProcedureRef] = useState("SOP-CAL-001 Rev A");
  const [recommendedStandard, setRecommendedStandard] = useState("Reference Standard");
  const [sections, setSections] = useState<SheetSection[]>([]);

  const [targetSectionId, setTargetSectionId] = useState<string>("");
  const [genStart, setGenStart] = useState("0");
  const [genEnd, setGenEnd] = useState("1");
  const [genStep, setGenStep] = useState("0.25");
  const [genInUnit, setGenInUnit] = useState("in");
  const [genOutUnit, setGenOutUnit] = useState("in");
  const [genOutFormula, setGenOutFormula] = useState("");
  const [genTolSpec, setGenTolSpec] = useState("0.1 + 2%rdg");

  const [genMode, setGenMode] = useState<"range" | "repeat" | "list" | "pinset">("range");
  const [genSuffix, setGenSuffix] = useState(" — Top");
  const [genRepeatCount, setGenRepeatCount] = useState("4");
  const [genValueList, setGenValueList] = useState("0.125, 0.250, 0.500, 1.000");

  const buildRowsForValue = (val: number, idx: number): TemplateRow[] => {
    const cleanIn = Number(val.toFixed(6));
    const cleanOut = Number(evaluateDerivedOutput(genOutFormula || "", cleanIn).toFixed(6));

    if (genMode === "pinset") {
      const orientations = [
        { tag: "Top", note: "Top surface check" },
        { tag: "Bottom", note: "Bottom surface check" },
        { tag: "90° Top", note: "Rotated 90° on top surface" },
        { tag: "90° Bottom", note: "Rotated 90° on bottom surface" },
      ];
      return orientations.map((ori, oIdx) => ({
        id: `pin-${Date.now()}-${idx}-${oIdx}`,
        rowKind: "datapoint",
        parameter: `${cleanIn} ${genInUnit} — ${ori.tag}${genSuffix ? ` ${genSuffix}` : ""}`,
        inputNominal: cleanIn,
        inputUnit: genInUnit,
        outputNominal: cleanOut,
        outputUnit: genOutUnit,
        outputFormula: genOutFormula,
        fullScale: cleanIn || 1,
        toleranceSpec: genTolSpec,
        instructions: ori.note,
      }));
    }

    return [
      {
        id: `gen-${Date.now()}-${idx}`,
        rowKind: "datapoint",
        parameter: `${cleanIn} ${genInUnit}${genSuffix}`,
        inputNominal: cleanIn,
        inputUnit: genInUnit,
        outputNominal: cleanOut,
        outputUnit: genOutUnit,
        outputFormula: genOutFormula,
        fullScale:
          Math.max(
            Math.abs(parseFloat(genStart) || 0),
            Math.abs(parseFloat(genEnd) || 0),
            Math.abs(cleanIn)
          ) || 100,
        toleranceSpec: genTolSpec,
        instructions: "",
      },
    ];
  };

  const handleGeneratePoints = () => {
    const secId = targetSectionId || sections[0]?.id;
    if (!secId) return;

    const generated: TemplateRow[] = [];

    if (genMode === "repeat") {
      const count = Math.min(100, Math.max(1, parseInt(genRepeatCount, 10) || 1));
      const baseVal = parseFloat(genStart) || 0;
      for (let i = 0; i < count; i++) {
        generated.push(...buildRowsForValue(baseVal, i));
      }
    } else if (genMode === "list") {
      const tokens = genValueList
        .split(/[\n,]+/)
        .map((t) => parseFloat(t.trim()))
        .filter((n) => !Number.isNaN(n));
      tokens.forEach((num, idx) => {
        generated.push(...buildRowsForValue(num, idx));
      });
    } else {
      const start = parseFloat(genStart);
      const end = parseFloat(genEnd);
      const step = Math.abs(parseFloat(genStep));
      if (Number.isNaN(start) || Number.isNaN(end) || !step || step <= 0) return;

      const dir = end >= start ? 1 : -1;
      let current = start;
      let idx = 0;
      while ((dir === 1 ? current <= end + 1e-9 : current >= end - 1e-9) && idx < 60) {
        generated.push(...buildRowsForValue(current, idx));
        current += dir * step;
        idx++;
      }
    }

    setSections((prev) =>
      prev.map((s) => (s.id === secId ? { ...s, rows: [...s.rows, ...generated] } : s))
    );
  };

  useEffect(() => {
    if (!isOpen) return;
    if (initialTemplate) {
      setArchetype(initialTemplate.archetype);
      setName(initialTemplate.name);
      setTypeId(initialTemplate.typeId);
      setSubtypeId(initialTemplate.subtypeId);
      setMake(initialTemplate.make);
      setModel(initialTemplate.model);
      setProcedureRef(initialTemplate.procedureRef);
      setRecommendedStandard(initialTemplate.recommendedStandard || "Reference Standard");
      setSections(initialTemplate.sections);
      setTargetSectionId(initialTemplate.sections[0]?.id || "");
    } else {
      const tId = defaultTypeId || taxonomy[0]?.id || "";
      const sId =
        defaultSubtypeId || taxonomy.find((t) => t.id === tId)?.subtypes[0]?.id || "";
      const firstSecId = `sec-${Date.now()}`;
      setArchetype("Dimensional");
      setName("New Calibration Sheet");
      setTypeId(tId);
      setSubtypeId(sId);
      setMake("");
      setModel("");
      setProcedureRef("SOP-CAL-100 Rev A");
      setRecommendedStandard("Gage Block / Laser Micrometer");
      setSections([
        {
          id: firstSecId,
          functionName: "Primary Check",
          rows: [
            {
              id: `row-${Date.now()}`,
              rowKind: "datapoint",
              parameter: "Nominal Check #1",
              inputNominal: 0.5,
              inputUnit: "in",
              outputNominal: 0.5,
              outputUnit: "in",
              outputFormula: "",
              fullScale: 1,
              toleranceSpec: "0.00005",
              instructions: "",
            },
          ],
        },
      ]);
      setTargetSectionId(firstSecId);
    }
  }, [isOpen, initialTemplate, defaultTypeId, defaultSubtypeId, taxonomy]);

  const handleArchetypeChange = (nextArch: SheetArchetype) => {
    setArchetype(nextArch);
    const preset = ARCHETYPE_PRESETS[nextArch];
    setGenInUnit(preset.inUnit);
    setGenOutUnit(preset.outUnit);
    setGenTolSpec(preset.tol);
    setRecommendedStandard(preset.refUnit);
  };

  const addSection = () => {
    const preset = ARCHETYPE_PRESETS[archetype];
    const newSec: SheetSection = {
      id: `sec-${Date.now()}`,
      functionName: `${preset.defaultFunction} #${sections.length + 1}`,
      rows: [],
    };
    setSections((prev) => [...prev, newSec]);
    setTargetSectionId(newSec.id);
  };

  const renameSection = (secId: string, functionName: string) => {
    setSections((prev) =>
      prev.map((s) => (s.id === secId ? { ...s, functionName } : s))
    );
  };

  const removeSection = (secId: string) => {
    if (sections.length <= 1) return;
    setSections((prev) => prev.filter((s) => s.id !== secId));
  };

  const addRowToSection = (secId: string, rowKind: "datapoint" | "label") => {
    const preset = ARCHETYPE_PRESETS[archetype];
    const newRow: TemplateRow =
      rowKind === "label"
        ? {
            id: `lbl-${Date.now()}`,
            rowKind: "label",
            parameter: "Section Break / Label",
            inputNominal: 0,
            inputUnit: "",
            outputNominal: 0,
            outputUnit: "",
            outputFormula: "",
            fullScale: 0,
            toleranceSpec: "",
            instructions: "",
          }
        : {
            id: `row-${Date.now()}`,
            rowKind: "datapoint",
            parameter: "Test Point",
            inputNominal: 0,
            inputUnit: preset.inUnit,
            outputNominal: 0,
            outputUnit: preset.outUnit,
            outputFormula: "",
            fullScale: 100,
            toleranceSpec: preset.tol,
            instructions: "",
          };

    setSections((prev) =>
      prev.map((s) => (s.id === secId ? { ...s, rows: [...s.rows, newRow] } : s))
    );
  };

  const updateRow = (
    secId: string,
    rowId: string,
    field: keyof TemplateRow,
    val: string | number
  ) => {
    setSections((prev) =>
      prev.map((s) => {
        if (s.id !== secId) return s;
        return {
          ...s,
          rows: s.rows.map((r) => {
            if (r.id !== rowId) return r;
            const updated = { ...r, [field]: val };
            if (field === "inputNominal" || field === "outputFormula") {
              updated.outputNominal = Number(
                evaluateDerivedOutput(
                  updated.outputFormula || "",
                  Number(updated.inputNominal) || 0
                ).toFixed(6)
              );
            }
            return updated;
          }),
        };
      })
    );
  };

  const removeRow = (secId: string, rowId: string) => {
    setSections((prev) =>
      prev.map((s) =>
        s.id === secId ? { ...s, rows: s.rows.filter((r) => r.id !== rowId) } : s
      )
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const payload: CalibrationSheetTemplate = {
      id: initialTemplate?.id || `TPL-${Math.floor(1000 + Math.random() * 9000)}`,
      name: name.trim(),
      archetype,
      typeId,
      subtypeId,
      make: make.trim() || "Universal",
      model: model.trim() || "All Models",
      procedureRef: procedureRef.trim(),
      recommendedStandard: recommendedStandard.trim(),
      revision: (initialTemplate?.revision || 0) + 1,
      updatedAt: "2026-12-12 09:03",
      sections,
    };

    onSaveTemplate(payload, !initialTemplate);
    onClose();
  };

  const selectedType = taxonomy.find((t) => t.id === typeId);

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/80 backdrop-blur-xs z-40"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 10 }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            className="fixed inset-4 bg-zinc-950 border border-zinc-800 rounded-2xl shadow-2xl z-50 flex flex-col overflow-hidden"
          >
            <div className="px-6 py-3.5 bg-zinc-900 border-b border-zinc-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <span className="px-2.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 font-mono text-[11px] text-indigo-300">
                  SHEET CREATOR
                </span>
                <h2 className="text-sm font-semibold text-zinc-100">
                  {initialTemplate
                    ? `Edit ${initialTemplate.name} (Rev ${initialTemplate.revision})`
                    : "Create Calibration Sheet"}
                </h2>
              </div>
              <button
                onClick={onClose}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-6 text-xs">
              {/* Sheet Type & Classification */}
              <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/80 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-zinc-400 font-medium">Sheet Type</label>
                    <select
                      value={archetype}
                      onChange={(e) => handleArchetypeChange(e.target.value as SheetArchetype)}
                      className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                    >
                      {ARCHETYPES.map((arch) => (
                        <option key={arch} value={arch}>
                          {arch}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className="text-zinc-400">Sheet Name *</label>
                    <input
                      required
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-zinc-400">Procedure Ref</label>
                    <input
                      type="text"
                      value={procedureRef}
                      onChange={(e) => setProcedureRef(e.target.value)}
                      className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-indigo-300"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-5 gap-3 pt-2 border-t border-zinc-800/70">
                  <div className="space-y-1">
                    <label className="text-zinc-400">Type</label>
                    <select
                      value={typeId}
                      onChange={(e) => {
                        const tid = e.target.value;
                        setTypeId(tid);
                        const firstSub = taxonomy.find((t) => t.id === tid)?.subtypes[0];
                        if (firstSub) setSubtypeId(firstSub.id);
                      }}
                      className="w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                    >
                      {taxonomy.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-zinc-400">Subtype</label>
                    <select
                      value={subtypeId}
                      onChange={(e) => setSubtypeId(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                    >
                      {selectedType?.subtypes.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-zinc-400">Make</label>
                    <input
                      type="text"
                      value={make}
                      onChange={(e) => setMake(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-zinc-400">Model</label>
                    <input
                      type="text"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-100"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-zinc-400">Default Standard</label>
                    <input
                      type="text"
                      value={recommendedStandard}
                      onChange={(e) => setRecommendedStandard(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200"
                    />
                  </div>
                </div>
              </div>

              {/* Range Generator */}
              <div className="p-4 rounded-xl bg-indigo-950/20 border border-indigo-500/30 space-y-3">
                <span className="font-semibold text-indigo-300 flex items-center gap-1.5">
                  <Wand2 className="w-3.5 h-3.5" />
                  Generate Points from Range & Step
                </span>

                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">Generation Mode</label>
                    <select
                      value={genMode}
                      onChange={(e) =>
                        setGenMode(
                          e.target.value as "range" | "repeat" | "list" | "pinset"
                        )
                      }
                      className="w-full h-8 px-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100"
                    >
                      <option value="range">Range & Step</option>
                      <option value="repeat">Multiple of Same Value</option>
                      <option value="list">Custom Value List</option>
                      <option value="pinset">Pin Gauge Set (Top / Bottom / 90°)</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">Point Suffix String</label>
                    <input
                      type="text"
                      placeholder='e.g., " — Top" or " (CW)"'
                      value={genSuffix}
                      onChange={(e) => setGenSuffix(e.target.value)}
                      className="w-full h-8 px-2.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-indigo-300"
                    />
                  </div>

                  {genMode === "repeat" && (
                    <div className="space-y-1">
                      <label className="text-[11px] text-zinc-400">Repeat Count</label>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={genRepeatCount}
                        onChange={(e) => setGenRepeatCount(e.target.value)}
                        className="w-full h-8 px-2.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-100"
                      />
                    </div>
                  )}

                  {genMode === "list" && (
                    <div className="md:col-span-2 space-y-1">
                      <label className="text-[11px] text-zinc-400">
                        Values (comma or newline separated)
                      </label>
                      <input
                        type="text"
                        placeholder="0.125, 0.250, 0.500, 1.000"
                        value={genValueList}
                        onChange={(e) => setGenValueList(e.target.value)}
                        className="w-full h-8 px-2.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-100"
                      />
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 md:grid-cols-9 gap-2 items-end">
                  <div className="col-span-2 space-y-1">
                    <label className="text-[11px] text-zinc-400">Function Section</label>
                    <select
                      value={targetSectionId}
                      onChange={(e) => setTargetSectionId(e.target.value)}
                      className="w-full h-8 px-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100"
                    >
                      {sections.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.functionName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">Start</label>
                    <input
                      type="number"
                      step="any"
                      value={genStart}
                      onChange={(e) => setGenStart(e.target.value)}
                      className="w-full h-8 px-2 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-100"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">End</label>
                    <input
                      type="number"
                      step="any"
                      value={genEnd}
                      onChange={(e) => setGenEnd(e.target.value)}
                      className="w-full h-8 px-2 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-100"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">Step</label>
                    <input
                      type="number"
                      step="any"
                      value={genStep}
                      onChange={(e) => setGenStep(e.target.value)}
                      className="w-full h-8 px-2 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-100"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">In / Out Unit</label>
                    <div className="flex gap-1">
                      <input
                        type="text"
                        value={genInUnit}
                        onChange={(e) => setGenInUnit(e.target.value)}
                        className="w-1/2 h-8 px-1.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-200"
                      />
                      <input
                        type="text"
                        value={genOutUnit}
                        onChange={(e) => setGenOutUnit(e.target.value)}
                        className="w-1/2 h-8 px-1.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-200"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">Calc Formula</label>
                    <input
                      type="text"
                      placeholder="x * 0.16 + 4"
                      value={genOutFormula}
                      onChange={(e) => setGenOutFormula(e.target.value)}
                      className="w-full h-8 px-2 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-200"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-zinc-400">Tol. Spec</label>
                    <input
                      type="text"
                      value={genTolSpec}
                      onChange={(e) => setGenTolSpec(e.target.value)}
                      className="w-full h-8 px-2 rounded bg-zinc-950 border border-zinc-800 font-mono text-amber-300"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={handleGeneratePoints}
                    className="h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
                  >
                    + Generate Points
                  </button>
                </div>
              </div>

              {/* Function Sections */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <Layers className="w-4 h-4 text-indigo-400" />
                    Sections ({sections.length})
                  </span>
                  <button
                    type="button"
                    onClick={addSection}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-indigo-400" />
                    Add Function Section
                  </button>
                </div>

                {sections.map((section) => (
                  <div
                    key={section.id}
                    className="rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-hidden"
                  >
                    <div className="px-4 py-2.5 bg-zinc-900 border-b border-zinc-800 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 flex-1">
                        <span className="text-[11px] font-mono text-indigo-400">FUNCTION:</span>
                        <input
                          type="text"
                          value={section.functionName}
                          onChange={(e) => renameSection(section.id, e.target.value)}
                          className="bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1 text-xs font-semibold text-zinc-100 w-72"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => addRowToSection(section.id, "label")}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-amber-300 cursor-pointer"
                        >
                          <Tag className="w-3 h-3" /> + Label / Break
                        </button>
                        <button
                          type="button"
                          onClick={() => addRowToSection(section.id, "datapoint")}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" /> + Row
                        </button>
                        {sections.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeSection(section.id)}
                            className="p-1 text-zinc-500 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-12 gap-1.5 px-3 py-2 bg-zinc-950/90 border-b border-zinc-800/80 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                      <div className="col-span-3">Point / Step</div>
                      <div className="col-span-1 text-right">Input</div>
                      <div className="col-span-1">In Unit</div>
                      <div className="col-span-1 text-right">Output</div>
                      <div className="col-span-1">Out Unit</div>
                      <div className="col-span-2">Tol. Spec (e.g. 0.1+2%rdg)</div>
                      <div className="col-span-1 text-right">Calc ±Tol</div>
                      <div className="col-span-2">Instructions</div>
                    </div>

                    <div className="divide-y divide-zinc-800/60">
                      {section.rows.map((row) => {
                        if (row.rowKind === "label") {
                          return (
                            <div
                              key={row.id}
                              className="px-3 py-2 bg-amber-500/5 flex items-center justify-between gap-3"
                            >
                              <div className="flex items-center gap-2 flex-1">
                                <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 font-mono text-[10px] text-amber-300">
                                  LABEL / BREAK
                                </span>
                                <input
                                  type="text"
                                  value={row.parameter}
                                  onChange={(e) =>
                                    updateRow(section.id, row.id, "parameter", e.target.value)
                                  }
                                  className="flex-1 bg-transparent border-b border-amber-500/30 text-amber-200 font-medium py-0.5"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => removeRow(section.id, row.id)}
                                className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        }

                        const tolEval = evaluateToleranceFormula(
                          row.toleranceSpec,
                          row.outputNominal,
                          row.fullScale
                        );
                        const hasDerivedFormula = Boolean(row.outputFormula?.trim());

                        return (
                          <div
                            key={row.id}
                            className="grid grid-cols-12 gap-1.5 px-3 py-2 items-center bg-zinc-950/40"
                          >
                            <div className="col-span-3 flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => removeRow(section.id, row.id)}
                                className="text-zinc-600 hover:text-rose-400 cursor-pointer shrink-0"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                              <input
                                type="text"
                                value={row.parameter}
                                onChange={(e) =>
                                  updateRow(section.id, row.id, "parameter", e.target.value)
                                }
                                className="w-full h-7 px-1.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-100"
                              />
                            </div>

                            <div className="col-span-1">
                              <input
                                type="number"
                                step="any"
                                value={row.inputNominal}
                                onChange={(e) =>
                                  updateRow(
                                    section.id,
                                    row.id,
                                    "inputNominal",
                                    parseFloat(e.target.value) || 0
                                  )
                                }
                                className="w-full h-7 px-1.5 text-right font-mono rounded bg-zinc-900 border border-zinc-800 text-zinc-100"
                              />
                            </div>

                            <div className="col-span-1">
                              <input
                                type="text"
                                value={row.inputUnit}
                                onChange={(e) =>
                                  updateRow(section.id, row.id, "inputUnit", e.target.value)
                                }
                                className="w-full h-7 px-1.5 font-mono rounded bg-zinc-900 border border-zinc-800 text-zinc-400"
                              />
                            </div>

                            <div className="col-span-1">
                              <input
                                type="number"
                                step="any"
                                readOnly={hasDerivedFormula}
                                value={row.outputNominal}
                                onChange={(e) =>
                                  updateRow(
                                    section.id,
                                    row.id,
                                    "outputNominal",
                                    parseFloat(e.target.value) || 0
                                  )
                                }
                                className={`w-full h-7 px-1.5 text-right font-mono rounded border ${
                                  hasDerivedFormula
                                    ? "bg-zinc-900/40 border-zinc-800/60 text-indigo-300 cursor-not-allowed"
                                    : "bg-zinc-900 border-zinc-800 text-zinc-100"
                                }`}
                              />
                            </div>

                            <div className="col-span-1">
                              <input
                                type="text"
                                value={row.outputUnit}
                                onChange={(e) =>
                                  updateRow(section.id, row.id, "outputUnit", e.target.value)
                                }
                                className="w-full h-7 px-1.5 font-mono rounded bg-zinc-900 border border-zinc-800 text-zinc-400"
                              />
                            </div>

                            <div className="col-span-2">
                              <input
                                type="text"
                                value={row.toleranceSpec}
                                onChange={(e) =>
                                  updateRow(section.id, row.id, "toleranceSpec", e.target.value)
                                }
                                className="w-full h-7 px-2 font-mono rounded bg-zinc-900 border border-zinc-800 text-amber-300"
                              />
                            </div>

                            <div className="col-span-1">
                              <div
                                title={
                                  tolEval.isFormula
                                    ? "Calculated tolerance (locked from manual edit)"
                                    : "Fixed tolerance"
                                }
                                className="h-7 px-1.5 rounded bg-zinc-900/50 border border-zinc-800/80 font-mono text-[11px] text-emerald-400 flex items-center justify-end gap-1 select-none"
                              >
                                {tolEval.isFormula && <Lock className="w-2.5 h-2.5 text-zinc-500" />}
                                ±{tolEval.formatted}
                              </div>
                            </div>

                            <div className="col-span-2 flex items-center gap-1">
                              <input
                                type="text"
                                placeholder="Instruction..."
                                value={row.instructions || ""}
                                onChange={(e) =>
                                  updateRow(section.id, row.id, "instructions", e.target.value)
                                }
                                className="w-full h-7 px-2 rounded bg-zinc-900 border border-zinc-800 text-zinc-300"
                              />
                              {row.instructions && (
                                <span title={row.instructions} className="text-indigo-400 shrink-0">
                                  <Info className="w-3.5 h-3.5" />
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-4 border-t border-zinc-800 flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Sheet
                </button>
              </div>
            </form>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}