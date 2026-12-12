import React, { useState, useMemo } from "react";
import {
  FolderTree,
  Plus,
  FileSpreadsheet,
  Layers,
  Pencil,
  ArrowUpDown,
} from "lucide-react";
import {
  CalibrationSheetTemplate,
  EquipmentType,
} from "../types/metrology";
import { SheetDesignerModal } from "../components/SheetDesignerModal";

interface Props {
  taxonomy: EquipmentType[];
  templates: CalibrationSheetTemplate[];
  onSaveTaxonomy: (updated: EquipmentType[], summary: string) => void;
  onSaveTemplate: (tpl: CalibrationSheetTemplate, isNew: boolean) => void;
  externalCreateTrigger?: boolean;
  onConsumeCreateTrigger?: () => void;
}

type SortKey = "type" | "make" | "model";

export function SheetTemplatesPage({
  taxonomy,
  templates,
  onSaveTaxonomy,
  onSaveTemplate,
  externalCreateTrigger,
  onConsumeCreateTrigger,
}: Props) {
  const [selectedTypeId, setSelectedTypeId] = useState<string>("ALL");
  const [selectedSubtypeId, setSelectedSubtypeId] = useState<string>("ALL");
  const [sortBy, setSortBy] = useState<SortKey>("type");

  const [newTypeName, setNewTypeName] = useState("");
  const [newSubtypeName, setNewSubtypeName] = useState("");

  const [designerOpen, setDesignerOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<CalibrationSheetTemplate | null>(null);

  React.useEffect(() => {
    if (externalCreateTrigger) {
      setEditingTemplate(null);
      setDesignerOpen(true);
      onConsumeCreateTrigger?.();
    }
  }, [externalCreateTrigger, onConsumeCreateTrigger]);

  const handleAddType = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTypeName.trim()) return;
    const newType: EquipmentType = {
      id: `type-${Date.now()}`,
      name: newTypeName.trim(),
      subtypes: [
        {
          id: `sub-${Date.now()}-1`,
          name: "General Instrument",
          defaultIntervalMonths: 12,
        },
      ],
    };
    onSaveTaxonomy([...taxonomy, newType], `Added Equipment Type "${newType.name}"`);
    setNewTypeName("");
  };

  const handleAddSubtype = (e: React.FormEvent, parentTypeId: string) => {
    e.preventDefault();
    if (!newSubtypeName.trim()) return;
    const newSub = {
      id: `sub-${Date.now()}`,
      name: newSubtypeName.trim(),
      defaultIntervalMonths: 12,
    };
    const updated = taxonomy.map((t) =>
      t.id === parentTypeId ? { ...t, subtypes: [...t.subtypes, newSub] } : t
    );
    onSaveTaxonomy(updated, `Added Subtype "${newSub.name}"`);
    setNewSubtypeName("");
  };

  const sortedAndFilteredTemplates = useMemo(() => {
    const filtered = templates.filter((tpl) => {
      if (selectedTypeId !== "ALL" && tpl.typeId !== selectedTypeId) return false;
      if (selectedSubtypeId !== "ALL" && tpl.subtypeId !== selectedSubtypeId) return false;
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === "make") return a.make.localeCompare(b.make);
      if (sortBy === "model") return a.model.localeCompare(b.model);
      const typeA = taxonomy.find((t) => t.id === a.typeId)?.name || "";
      const typeB = taxonomy.find((t) => t.id === b.typeId)?.name || "";
      return typeA.localeCompare(typeB);
    });
  }, [templates, selectedTypeId, selectedSubtypeId, sortBy, taxonomy]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Column: Type & Subtype Taxonomy */}
      <div className="lg:col-span-4 space-y-4">
        <div className="p-4 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-300 flex items-center gap-1.5">
              <FolderTree className="w-3.5 h-3.5 text-indigo-400" />
              Equipment Taxonomy
            </h2>
            <button
              type="button"
              onClick={() => {
                setSelectedTypeId("ALL");
                setSelectedSubtypeId("ALL");
              }}
              className="text-[11px] text-indigo-400 hover:underline cursor-pointer"
            >
              Show All ({templates.length})
            </button>
          </div>

          <form onSubmit={handleAddType} className="flex gap-1.5">
            <input
              type="text"
              placeholder="New Equipment Type..."
              value={newTypeName}
              onChange={(e) => setNewTypeName(e.target.value)}
              className="flex-1 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              className="px-2.5 h-8 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </form>

          <div className="space-y-2 pt-1">
            {taxonomy.map((type) => {
              const isTypeOpen = selectedTypeId === type.id;
              return (
                <div
                  key={type.id}
                  className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTypeId(isTypeOpen ? "ALL" : type.id);
                      setSelectedSubtypeId("ALL");
                    }}
                    className={`w-full px-3 py-2 text-left text-xs font-medium flex items-center justify-between cursor-pointer ${
                      isTypeOpen ? "bg-zinc-800/80 text-white" : "text-zinc-300 hover:bg-zinc-900"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Layers className="w-3.5 h-3.5 text-indigo-400" />
                      {type.name}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-500">
                      {type.subtypes.length}
                    </span>
                  </button>

                  {isTypeOpen && (
                    <div className="p-2 space-y-1 border-t border-zinc-800/70 bg-zinc-950">
                      {type.subtypes.map((sub) => {
                        const isSubActive = selectedSubtypeId === sub.id;
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={() =>
                              setSelectedSubtypeId(isSubActive ? "ALL" : sub.id)
                            }
                            className={`w-full px-2.5 py-1.5 rounded-md text-left text-xs flex items-center justify-between cursor-pointer ${
                              isSubActive
                                ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                                : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
                            }`}
                          >
                            <span className="truncate">{sub.name}</span>
                          </button>
                        );
                      })}

                      <form
                        onSubmit={(e) => handleAddSubtype(e, type.id)}
                        className="flex gap-1.5 pt-1.5"
                      >
                        <input
                          type="text"
                          placeholder="New Subtype..."
                          value={newSubtypeName}
                          onChange={(e) => setNewSubtypeName(e.target.value)}
                          className="flex-1 h-7 px-2 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-200"
                        />
                        <button
                          type="submit"
                          className="px-2 h-7 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 cursor-pointer"
                        >
                          + Sub
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Right Column: Sorted Calibration Sheets Library */}
      <div className="lg:col-span-8 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-zinc-900/50 border border-zinc-800/80 text-xs">
          <div className="flex items-center gap-2 text-zinc-400">
            <ArrowUpDown className="w-3.5 h-3.5 text-indigo-400" />
            <span>Sort Sheets By:</span>
            {(["type", "make", "model"] as SortKey[]).map((key) => (
              <button
                key={key}
                onClick={() => setSortBy(key)}
                className={`px-2.5 py-1 rounded-md font-medium capitalize cursor-pointer ${
                  sortBy === key
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {key}
              </button>
            ))}
          </div>

          <span className="font-mono text-[11px] text-zinc-500">
            {sortedAndFilteredTemplates.length} sheets
          </span>
        </div>

        <div className="space-y-3">
          {sortedAndFilteredTemplates.map((tpl) => {
            const typeObj = taxonomy.find((t) => t.id === tpl.typeId);
            const subObj = typeObj?.subtypes.find((s) => s.id === tpl.subtypeId);
            const totalPoints = tpl.sections.reduce(
              (acc, sec) => acc + sec.rows.filter((r) => r.rowKind === "datapoint").length,
              0
            );

            return (
              <div
                key={tpl.id}
                className="p-4 rounded-xl bg-zinc-900/40 border border-zinc-800/80 hover:border-zinc-700/80 transition-colors flex items-center justify-between gap-4 text-xs"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 font-mono text-[11px] text-indigo-300">
                      {tpl.archetype}
                    </span>
                    <span className="font-mono text-zinc-400">
                      {tpl.make} • {tpl.model}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500">
                      Rev {tpl.revision}
                    </span>
                  </div>

                  <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
                    <FileSpreadsheet className="w-4 h-4 text-indigo-400" />
                    {tpl.name}
                  </h3>

                  <p className="text-[11px] text-zinc-400">
                    {typeObj?.name} → {subObj?.name} • {tpl.sections.length} function sections ({totalPoints} test points) • {tpl.procedureRef}
                  </p>
                </div>

                <button
                  onClick={() => {
                    setEditingTemplate(tpl);
                    setDesignerOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium shrink-0 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5 text-indigo-400" />
                  Open Sheet Designer
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <SheetDesignerModal
        isOpen={designerOpen}
        taxonomy={taxonomy}
        initialTemplate={editingTemplate}
        defaultTypeId={selectedTypeId !== "ALL" ? selectedTypeId : undefined}
        defaultSubtypeId={selectedSubtypeId !== "ALL" ? selectedSubtypeId : undefined}
        onClose={() => setDesignerOpen(false)}
        onSaveTemplate={onSaveTemplate}
      />
    </div>
  );
}