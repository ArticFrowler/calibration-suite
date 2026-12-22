import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  FolderPlus,
  Info,
  Plus,
  Save,
  Tag,
  Trash2,
  Undo2,
  SlidersHorizontal,
  Wand2,
  X,
  ListChecks,
  PencilLine,
  Calculator,
  Sigma,
} from "lucide-react";
import { Modal, useEscapeLayer } from "./ui/Modal";
import { useConfirm } from "./ui/Confirm";
import { Field, Select, TextInput } from "./ui/Field";
import { NumericInput, OptionalNumericInput } from "./NumericInput";
import { actualRunMinutes, formatMinutes } from "../utils/planning";
import { SheetPreview } from "./SheetPreview";
import { ProceduresModal } from "./ProceduresModal";
import { AttachmentLink } from "./ui/FilePicker";
import { CalibrationSheetTemplate, RowKind, StandardNeed, SheetArchetype, SheetSection, TemplateRow, ToleranceDirection, Distribution, UutFactor, UutUncertainty } from "../types/metrology";
import { evaluateFormula, formulaRefs, FORMULA_EXAMPLES, RESERVED_NAMES } from "../utils/formula";
import { evaluateDerivedOutputDetailed, evaluateToleranceFormula, plainNumber, toleranceLimits } from "../utils/metrologyMath";
import { newId, nextSequentialId } from "../utils/ids";
import * as api from "../data/api";
import { useAssetViews, useDb } from "../data/hooks";
import { isWildcardModel, templateMatchScore, templatePointCount } from "../data/views";
import { notify, withToast } from "../utils/notify";
import { MakeModelFields } from "./MakeModelFields";
import { ListPicker } from "./ui/ListPicker";
import { archetypeFor, suggestedSheetName } from "../utils/catalog";
import { getState } from "../data/store";
import { StandardNeedsEditor } from "./StandardNeedsEditor";
import { needLabel, needsOf } from "../utils/standards";

/**
 * Sheet Designer (D5): three steps, Details → Points → Review.
 * The designer sets tolerance only; uncertainty, TUR and PoC come from the uncertainty data
 * during the run (D10), so there are no uncertainty fields here.
 */

export type DesignerMode =
  | { kind: "new"; typeId?: string; subtypeId?: string; make?: string; model?: string; departmentId?: string }
  | { kind: "edit"; template: CalibrationSheetTemplate }
  | { kind: "copy"; template: CalibrationSheetTemplate };

interface Props {
  mode: DesignerMode | null;
  onClose: () => void;
  onSaved?: (t: CalibrationSheetTemplate) => void;
}


/** Starting units, tolerance and first section name for each kind of sheet (the "preset" start). */
const PRESETS: Record<SheetArchetype, { section: string; inUnit: string; outUnit: string; tol: string }> = {
  Dimensional: { section: "Diameter", inUnit: "in", outUnit: "in", tol: "0.0002" },
  "Electrical / Multifunction": { section: "DC Voltage", inUnit: "V", outUnit: "V", tol: "0.05%rdg + 0.002" },
  "Pressure / Pneumatic": { section: "Ascending Pressure", inUnit: "psi", outUnit: "psi", tol: "0.05%FS" },
  "Mechanical / Torque": { section: "Clockwise Torque", inUnit: "N·m", outUnit: "N·m", tol: "4%rdg" },
  "RF & Microwave": { section: "RF Output Level", inUnit: "dBm", outUnit: "dBm", tol: "0.25" },
  "Temperature / RTD": { section: "Temperature", inUnit: "°C", outUnit: "°C", tol: "0.1" },
  "Generic Custom": { section: "Measurement", inUnit: "", outUnit: "", tol: "" },
};

const MAX_GENERATED = 2000;

/** Tolerance direction choices (D5): both ways, plus only, minus only. */
const DIRECTIONS: { value: ToleranceDirection; label: string; title: string }[] = [
  { value: "±", label: "±", title: "Both ways: nominal − T to nominal + T" },
  { value: "+", label: "+", title: "Plus only: nominal to nominal + T (e.g. a plus pin)" },
  { value: "-", label: "−", title: "Minus only: nominal − T to nominal (e.g. a minus pin)" },
];

/** Small ± / + / − selector used on rows, in Add points and in Set for all. */
function DirectionSelect({
  value,
  onChange,
  className,
}: {
  value: ToleranceDirection | undefined;
  onChange: (d: ToleranceDirection) => void;
  className?: string;
}) {
  return (
    <select
      value={value ?? "±"}
      aria-label="Tolerance direction"
      title={DIRECTIONS.find((d) => d.value === (value ?? "±"))?.title}
      onChange={(e) => onChange(e.target.value as ToleranceDirection)}
      className={`h-7 px-1 rounded bg-zinc-950 border border-zinc-800 font-mono text-amber-300 ${className ?? ""}`}
    >
      {DIRECTIONS.map((d) => (
        <option key={d.value} value={d.value} title={d.title}>
          {d.label}
        </option>
      ))}
    </select>
  );
}
const STEPS = ["Details", "Points", "Review"] as const;

const copySections = (sections: SheetSection[]): SheetSection[] =>
  sections.map((s) => ({ ...s, id: newId("sec"), rows: s.rows.map((r) => ({ ...r, id: newId("row") })) }));

function blankRow(prev: TemplateRow | undefined, arch: SheetArchetype): TemplateRow {
  const p = PRESETS[arch];
  return {
    id: newId("row"),
    rowKind: "datapoint",
    parameter: "",
    inputNominal: 0,
    inputUnit: prev?.inputUnit ?? p.inUnit,
    outputNominal: 0,
    outputUnit: prev?.outputUnit ?? p.outUnit,
    outputFormula: prev?.outputFormula ?? "",
    fullScale: prev?.fullScale,
    toleranceSpec: prev?.toleranceSpec ?? p.tol,
    toleranceDirection: prev?.toleranceDirection,
    resolution: prev?.resolution,
    instructions: "",
  };
}

interface Issue {
  level: "error" | "warning";
  text: string;
  sectionId?: string;
  rowId?: string;
}

function findIssues(name: string, sections: SheetSection[], needs: StandardNeed[] = []): Issue[] {
  const out: Issue[] = [];
  if (!name.trim()) out.push({ level: "error", text: "The sheet needs a name." });
  if (!sections.length) out.push({ level: "error", text: "Add at least one section." });
  if (!needs.length) out.push({ level: "error", text: "Add at least one standard the sheet needs (Details step)." });
  // Tags and formulas work across the whole sheet.
  const tagOwners = new Map<string, number>();
  for (const r of sections.flatMap((x) => x.rows)) if (r.tag && r.rowKind !== "label" && r.rowKind !== "check") tagOwners.set(r.tag.toLowerCase(), (tagOwners.get(r.tag.toLowerCase()) ?? 0) + 1);
  const tagVars = Object.fromEntries([...tagOwners.keys()].map((t) => [t, 1]));
  const calcByTag = new Map(sections.flatMap((x) => x.rows).filter((r) => r.rowKind === "calc" && r.tag).map((r) => [r.tag!.toLowerCase(), r]));
  const loops = (start: TemplateRow): boolean => {
    const seen = new Set<string>();
    const walk = (r: TemplateRow): boolean => {
      for (const ref of formulaRefs(r.formula ?? "")) {
        const k = ref.toLowerCase();
        if (start.tag && k === start.tag.toLowerCase()) return true;
        const next = calcByTag.get(k);
        if (next && !seen.has(k)) {
          seen.add(k);
          if (walk(next)) return true;
        }
      }
      return false;
    };
    return walk(start);
  };
  sections.forEach((sec, si) => {
    const secName = sec.functionName.trim() || `Section ${si + 1}`;
    sec.rows.forEach((r, ri) => {
      if (r.rowKind === "label" || r.rowKind === "datapoint") {
        if (r.rowKind === "datapoint" && r.tag && (tagOwners.get(r.tag.toLowerCase()) ?? 0) > 1) out.push({ level: "error", text: `${secName}: tag ${r.tag} is used twice.`, sectionId: sec.id, rowId: r.id });
        return;
      }
      const label = r.parameter.trim() || `row ${ri + 1}`;
      if (!r.parameter.trim()) out.push({ level: "error", text: `${secName}: a ${r.rowKind === "check" ? "check" : r.rowKind === "input" ? "value" : "calculated"} row has no name.`, sectionId: sec.id, rowId: r.id });
      if (r.rowKind === "check") return;
      if (r.rowKind === "input" && !r.tag) out.push({ level: "warning", text: `${secName} › ${label}: give it a tag so formulas can use it.`, sectionId: sec.id, rowId: r.id });
      if (r.tag && (tagOwners.get(r.tag.toLowerCase()) ?? 0) > 1) out.push({ level: "error", text: `${secName} › ${label}: tag ${r.tag} is used twice.`, sectionId: sec.id, rowId: r.id });
      if (r.tag && RESERVED_NAMES.includes(r.tag.toLowerCase())) out.push({ level: "error", text: `${secName} › ${label}: "${r.tag}" is a formula word; pick another tag.`, sectionId: sec.id, rowId: r.id });
      if (r.rowKind === "calc") {
        const f = evaluateFormula(r.formula ?? "", tagVars);
        if (!r.formula?.trim()) out.push({ level: "error", text: `${secName} › ${label}: no formula.`, sectionId: sec.id, rowId: r.id });
        else if (f.error) out.push({ level: "error", text: `${secName} › ${label}: ${f.error}.`, sectionId: sec.id, rowId: r.id });
        else if (r.tag && loops(r)) out.push({ level: "error", text: `${secName} › ${label}: the formula ends up using its own result.`, sectionId: sec.id, rowId: r.id });
        if (r.toleranceSpec.trim()) {
          const tol = evaluateToleranceFormula(r.toleranceSpec, r.outputNominal, r.fullScale, r.outputUnit);
          if (tol.error) out.push({ level: "error", text: `${secName} › ${label}: ${tol.error}.`, sectionId: sec.id, rowId: r.id });
        }
      }
    });
    if (!sec.functionName.trim()) out.push({ level: "error", text: `Section ${si + 1} has no name.`, sectionId: sec.id });
    const points = sec.rows.filter((r) => r.rowKind === "datapoint");
    if (!sec.rows.some((r) => r.rowKind !== "label")) out.push({ level: "warning", text: `${secName} has no points.`, sectionId: sec.id });
    const seen = new Set<string>();
    points.forEach((r, ri) => {
      const label = r.parameter.trim() || `point ${ri + 1}`;
      if (!r.parameter.trim()) out.push({ level: "warning", text: `${secName}: point ${ri + 1} has no name.`, sectionId: sec.id, rowId: r.id });
      const key = r.parameter.trim().toLowerCase();
      if (key && seen.has(key)) out.push({ level: "warning", text: `${secName}: "${r.parameter}" appears twice.`, sectionId: sec.id, rowId: r.id });
      seen.add(key);
      const tol = evaluateToleranceFormula(r.toleranceSpec, r.outputNominal, r.fullScale, r.outputUnit);
      if (!r.toleranceSpec.trim()) out.push({ level: "error", text: `${secName} › ${label}: no tolerance spec.`, sectionId: sec.id, rowId: r.id });
      else if (tol.error) out.push({ level: "error", text: `${secName} › ${label}: ${tol.error}.`, sectionId: sec.id, rowId: r.id });
      if (!r.resolution) out.push({ level: "warning", text: `${secName} › ${label}: no resolution, so readings aren't rounded and MU leaves it out.`, sectionId: sec.id, rowId: r.id });
      if (r.outputFormula?.trim()) {
        const f = evaluateDerivedOutputDetailed(r.outputFormula, r.inputNominal);
        if (f.error) out.push({ level: "error", text: `${secName} › ${label}: output formula: ${f.error}.`, sectionId: sec.id, rowId: r.id });
      }
    });
  });
  return out;
}

export function SheetDesignerModal({ mode, onClose, onSaved }: Props) {
  // The page remounts this (key) for each open, so state starts fresh from `mode`.
  const db = useDb();
  const assets = useAssetViews();
  const confirm = useConfirm();
  const source = mode && mode.kind !== "new" ? mode.template : undefined;
  const isEdit = mode?.kind === "edit";

  const firstType = db.taxonomy.find((t) => t.active !== false);
  const asNew = mode?.kind === "new" ? mode : undefined;
  const initialTypeId = source?.typeId ?? asNew?.typeId ?? firstType?.id ?? "";
  const initialSubtypeId =
    source?.subtypeId ??
    (asNew?.typeId === initialTypeId ? asNew?.subtypeId : undefined) ??
    db.taxonomy.find((t) => t.id === initialTypeId)?.subtypes.find((s) => s.active !== false)?.id ??
    "";

  const [step, setStep] = useState(0);
  const [startFrom, setStartFrom] = useState<"blank" | "preset" | "copy">(mode?.kind === "copy" ? "copy" : "preset");
  const [copyFromId, setCopyFromId] = useState(source?.id ?? "");
  // Built from an asset: start with a name from its make, model and subtype (can be changed).
  const [name, setName] = useState(() =>
    mode?.kind === "copy"
      ? `${source!.name} (copy)`
      : source
        ? source.name
        : asNew?.make || asNew?.model
          ? suggestedSheetName(asNew.make ?? "", asNew.model ?? "", db.taxonomy.find((t) => t.id === initialTypeId)?.subtypes.find((x) => x.id === initialSubtypeId)?.name ?? "")
          : ""
  );
  const isEditMode = mode?.kind === "edit";
  const startFromRef = useRef(startFrom);
  startFromRef.current = startFrom;
  const pointsChangedRef = useRef<() => boolean>(() => false);
  const [typeId, setTypeId] = useState(initialTypeId);
  const [subtypeId, setSubtypeId] = useState(initialSubtypeId);
  // The kind of sheet (units, presets) follows from the type and subtype; no separate choice.
  const typeName = db.taxonomy.find((t) => t.id === typeId)?.name ?? "";
  const subtypeName = db.taxonomy.find((t) => t.id === typeId)?.subtypes.find((x) => x.id === subtypeId)?.name ?? "";
  const archetype: SheetArchetype = archetypeFor(typeName, subtypeName);
  const archFor = (tid: string, sid: string) => {
    const t = db.taxonomy.find((x) => x.id === tid);
    return archetypeFor(t?.name ?? "", t?.subtypes.find((x) => x.id === sid)?.name ?? "");
  };
  const [make, setMake] = useState(source?.make ?? asNew?.make ?? "");
  const [model, setModel] = useState(source?.model ?? asNew?.model ?? "");
  // The name fills itself in from make, model and subtype until it's typed over.
  const [nameAuto, setNameAuto] = useState(!source);
  const subNameOf = (tid: string, sid: string) => db.taxonomy.find((t) => t.id === tid)?.subtypes.find((x) => x.id === sid)?.name ?? "";
  const identity = (p: { make?: string; model?: string; typeId?: string; subtypeId?: string }) => {
    const mk = p.make ?? make;
    const md = p.model ?? model;
    const tid = p.typeId ?? typeId;
    const sid = p.subtypeId ?? subtypeId;
    if (p.make !== undefined) setMake(mk);
    if (p.model !== undefined) setModel(md);
    if (p.typeId !== undefined) setTypeId(tid);
    if (p.subtypeId !== undefined) setSubtypeId(sid);
    if (nameAuto) setName(suggestedSheetName(mk, md, subNameOf(tid, sid)));
    // A new preset sheet with no points yet follows the type's kind.
    if (!isEditMode && startFromRef.current === "preset" && !pointsChangedRef.current() && archFor(tid, sid) !== archFor(typeId, subtypeId))
      change(() => presetSections(archFor(tid, sid)));
  };
  const [procedureId, setProcedureId] = useState(source?.procedureId ?? "");
  const [pickingProcedure, setPickingProcedure] = useState(false);
  const procedure = db.procedures.find((p) => p.id === procedureId);
  const procedureSop = db.attachments.find((a) => a.id === procedure?.sopAttachmentId && a.active);
  const [needs, setNeeds] = useState<StandardNeed[]>(() => needsOf(db, source).map((n) => (n.id.startsWith("legacy-") ? { ...n, id: newId("need") } : n)));
  const [minutesPerUnit, setMinutesPerUnit] = useState<number | undefined>(source?.minutesPerUnit);
  const [canBeSealed, setCanBeSealed] = useState(Boolean(source?.canBeSealed));
  const actual = source && mode?.kind === "edit" ? actualRunMinutes(db, source.id) : null;
  const [revisionNote, setRevisionNote] = useState("");

  const presetSections = (arch: SheetArchetype): SheetSection[] => [{ id: newId("sec"), functionName: PRESETS[arch].section, rows: [] }];
  const [sections, setSections] = useState<SheetSection[]>(() =>
    mode?.kind === "edit" ? source!.sections : mode?.kind === "copy" ? copySections(source!.sections) : presetSections(archetypeFor(typeName, subtypeName)),
  );

  // Undo (D5 step 7): each action pushes the previous sections; typing in one field pushes once.
  // Refs hold the latest values so the row callbacks below can stay the same between renders.
  const sectionsRef = useRef(sections);
  const [history, setHistory] = useState<SheetSection[][]>([]);
  const historyRef = useRef(history);
  const lastEditKey = useRef<string>("");
  const change = useCallback((fn: (s: SheetSection[]) => SheetSection[], editKey?: string) => {
    const prev = sectionsRef.current;
    const next = fn(prev);
    if (next === prev) return;
    if (!editKey || editKey !== lastEditKey.current) {
      historyRef.current = [...historyRef.current.slice(-49), prev];
      setHistory(historyRef.current);
    }
    lastEditKey.current = editKey ?? "";
    sectionsRef.current = next;
    setSections(next);
  }, []);
  const undo = () => {
    const h = historyRef.current;
    if (!h.length) return;
    const prev = h[h.length - 1];
    historyRef.current = h.slice(0, -1);
    setHistory(historyRef.current);
    lastEditKey.current = "";
    sectionsRef.current = prev;
    setSections(prev);
  };

  // The discipline (Details) sets the starting units, tolerance and section name. When it changes,
  // points still on the old defaults follow it; anything the user typed stays as it is.
  const prevArchetype = useRef(archetype);
  useEffect(() => {
    const from = PRESETS[prevArchetype.current];
    const to = PRESETS[archetype];
    prevArchetype.current = archetype;
    if (from === to) return;
    let n = 0;
    const next = sectionsRef.current.map((sec) => ({
      ...sec,
      functionName: sec.functionName === from.section ? to.section : sec.functionName,
      rows: sec.rows.map((r) => {
        if (r.rowKind !== "datapoint") return r;
        const upd = {
          ...r,
          inputUnit: r.inputUnit === from.inUnit ? to.inUnit : r.inputUnit,
          outputUnit: r.outputUnit === from.outUnit ? to.outUnit : r.outputUnit,
          toleranceSpec: r.toleranceSpec === from.tol ? to.tol : r.toleranceSpec,
        };
        if (upd.inputUnit !== r.inputUnit || upd.outputUnit !== r.outputUnit || upd.toleranceSpec !== r.toleranceSpec) n++;
        return upd;
      }),
    }));
    if (n || next.some((x, i) => x.functionName !== sectionsRef.current[i].functionName)) {
      change(() => next);
      if (n) notify.info(`${n} point${n === 1 ? "" : "s"} still on the old defaults now use ${archetype}'s units and tolerance. Points you changed are left as they are.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archetype]);

  const [openNotes, setOpenNotes] = useState<Set<string>>(new Set());
  const toggleNotes = useCallback(
    (rowId: string) =>
      setOpenNotes((s) => {
        const n = new Set(s);
        if (n.has(rowId)) n.delete(rowId);
        else n.add(rowId);
        return n;
      }),
    [],
  );
  const [genFor, setGenFor] = useState<string | null>(null);
  const [bulkFor, setBulkFor] = useState<string | null>(null);
  const [calcFor, setCalcFor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Unsaved-changes check (D5 step 9).
  const snapshot = () => JSON.stringify({ name, typeId, subtypeId, make, model, procedureId, needs, minutesPerUnit, canBeSealed, sections });
  const opened = useRef<string | null>(null);
  if (opened.current === null) opened.current = snapshot();
  const requestClose = async () => {
    if (
      snapshot() !== opened.current &&
      !(await confirm({
        title: "Close the sheet designer?",
        message: "Your unsaved changes will be lost.",
        confirmLabel: "Discard changes",
        cancelLabel: "Keep editing",
        danger: true,
      }))
    )
      return;
    onClose();
  };

  const types = db.taxonomy.filter((t) => t.active !== false || t.id === typeId);
  const subtypes = (db.taxonomy.find((t) => t.id === typeId)?.subtypes ?? []).filter((s) => s.active !== false || s.id === subtypeId);
  const copyable = db.templates.filter((t) => t.active).sort((a, b) => a.name.localeCompare(b.name));

  // Units already used on sheets, plus common ones, offered in every unit box.
  const unitOptions = useMemo(() => {
    const set = new Set([
      "V",
      "mV",
      "µV",
      "A",
      "mA",
      "µA",
      "Ω",
      "kΩ",
      "MΩ",
      "Hz",
      "kHz",
      "MHz",
      "dBm",
      "W",
      "psi",
      "bar",
      "kPa",
      "inH2O",
      "in",
      "mm",
      "µm",
      "°C",
      "°F",
      "N·m",
      "lbf·ft",
      "lbf·in",
      "g",
      "kg",
      "s",
    ]);
    for (const t of db.templates)
      for (const sec of t.sections)
        for (const r of sec.rows) {
          if (r.inputUnit) set.add(r.inputUnit);
          if (r.outputUnit) set.add(r.outputUnit);
        }
    return [...set];
  }, [db.templates]);

  // Live fit check (connects the sheet to the assets it will be offered for).
  const draftMatch = { make: make.trim() || "Universal", model: model.trim() || "All Models", subtypeId };
  const fits = assets.filter((a) => a.lifecycle === "Active" && templateMatchScore(a, draftMatch) >= 2);
  const sameModelSheet = db.templates.find(
    (t) =>
      t.active &&
      t.id !== (isEdit ? source!.id : "") &&
      !isWildcardModel(draftMatch.model) &&
      t.make.trim().toLowerCase() === draftMatch.make.toLowerCase() &&
      t.model.trim().toLowerCase() === draftMatch.model.toLowerCase(),
  );
  const pointsChanged = () => sections.some((s) => s.rows.length > 0) || sections.length > 1;
  pointsChangedRef.current = pointsChanged;

  const applyStart = async (kind: "blank" | "preset" | "copy", arch = archetype, fromId = copyFromId) => {
    if (
      pointsChanged() &&
      !(await confirm({
        title: "Replace the points?",
        message: "The sections and points you've added so far will be replaced.",
        confirmLabel: "Replace",
        danger: true,
      }))
    )
      return false;
    setStartFrom(kind);
    if (kind === "copy") {
      const t = db.templates.find((x) => x.id === fromId);
      if (!t) return true;
      change(() => copySections(t.sections));
      setTypeId(t.typeId);
      setSubtypeId(t.subtypeId);
      setMake(t.make);
      setModel(t.model);
      setProcedureId(t.procedureId ?? "");
      setNeeds(needsOf(db, t).map((n) => ({ ...n, id: newId("need") })));
      setMinutesPerUnit(t.minutesPerUnit);
      setCanBeSealed(Boolean(t.canBeSealed));
      if (!name.trim() || nameAuto) {
        setName(`${t.name} (copy)`);
        setNameAuto(false);
      }
    } else if (kind === "preset") {
      change(() => presetSections(arch));
    } else {
      change(() => [{ id: newId("sec"), functionName: "", rows: [] }]);
    }
    return true;
  };

  // ----- section and row edits -----
  const addSection = () =>
    change((prev) => [...prev, { id: newId("sec"), functionName: startFrom === "blank" ? "" : PRESETS[archetype].section, rows: [] }]);
  const moveSection = (id: string, dir: -1 | 1) =>
    change((prev) => {
      const i = prev.findIndex((s) => s.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const removeSection = async (sec: SheetSection) => {
    if (
      sec.rows.length &&
      !(await confirm({
        title: `Delete ${sec.functionName || "this section"}?`,
        message: `Its ${sec.rows.length} row(s) go with it. Undo brings them back.`,
        confirmLabel: "Delete",
        danger: true,
      }))
    )
      return;
    change((prev) => prev.filter((s) => s.id !== sec.id));
  };
  const duplicateSection = (id: string) =>
    change((prev) => {
      const i = prev.findIndex((s) => s.id === id);
      if (i < 0) return prev;
      const copy = copySections([prev[i]])[0];
      copy.functionName = `${prev[i].functionName} (copy)`;
      const next = [...prev];
      next.splice(i + 1, 0, copy);
      return next;
    });
  const bulkApply = (secId: string, patch: Partial<TemplateRow>) =>
    change((prev) =>
      prev.map((s) =>
        s.id !== secId
          ? s
          : {
              ...s,
              rows: s.rows.map((r) => {
                if (r.rowKind !== "datapoint") return r;
                const next = { ...r, ...patch };
                if ("outputFormula" in patch && next.outputFormula?.trim()) {
                  const f = evaluateDerivedOutputDetailed(next.outputFormula, next.inputNominal);
                  if (!f.error) next.outputNominal = Number(f.value.toFixed(9));
                }
                return next;
              }),
            },
      ),
    );
  const renameSection = (id: string, functionName: string) =>
    change((prev) => prev.map((s) => (s.id === id ? { ...s, functionName } : s)), `sec:${id}`);
  const setSectionUut = (id: string, uut: UutUncertainty) => change((prev) => prev.map((s) => (s.id === id ? { ...s, uut } : s)), `uut:${id}`);
  const [uutFor, setUutFor] = useState<string | null>(null);

  const addRow = (secId: string, kind: RowKind, patch?: Partial<TemplateRow>) =>
    change((prev) =>
      prev.map((s) => {
        if (s.id !== secId) return s;
        const last = [...s.rows].reverse().find((r) => r.rowKind === "datapoint");
        const bare: TemplateRow = { id: newId("row"), rowKind: kind, parameter: "", inputNominal: 0, inputUnit: "", outputNominal: 0, outputUnit: last?.outputUnit ?? PRESETS[archetype].outUnit, toleranceSpec: "" };
        const row: TemplateRow =
          kind === "label"
            ? { ...bare, id: newId("lbl"), outputUnit: "" }
            : kind === "check"
              ? { ...bare, outputUnit: "" }
              : kind === "input" || kind === "calc"
                ? { ...bare, tag: nextTag(prev), ...(kind === "calc" ? { toleranceSpec: "", resolution: last?.resolution } : {}) }
                : blankRow(last, archetype);
        return { ...s, rows: [...s.rows, { ...row, ...patch }] };
      }),
    );
  const updateRow = useCallback(
    (secId: string, rowId: string, patch: Partial<TemplateRow>, field: string) =>
      change(
        (prev) =>
          prev.map((s) =>
            s.id !== secId
              ? s
              : {
                  ...s,
                  rows: s.rows.map((r) => {
                    if (r.id !== rowId) return r;
                    const next = { ...r, ...patch };
                    if ("inputNominal" in patch || "outputFormula" in patch) {
                      if (next.outputFormula?.trim()) {
                        const f = evaluateDerivedOutputDetailed(next.outputFormula, next.inputNominal);
                        if (!f.error) next.outputNominal = Number(f.value.toFixed(9));
                      } else if ("inputNominal" in patch && r.outputNominal === r.inputNominal) {
                        // Output was following the input; keep it following.
                        next.outputNominal = next.inputNominal;
                      }
                    }
                    return next;
                  }),
                },
          ),
        `row:${rowId}:${field}`,
      ),
    [change],
  );
  const moveRow = useCallback(
    (secId: string, rowId: string, dir: -1 | 1) =>
      change((prev) =>
        prev.map((s) => {
          if (s.id !== secId) return s;
          const i = s.rows.findIndex((r) => r.id === rowId);
          const j = i + dir;
          if (i < 0 || j < 0 || j >= s.rows.length) return s;
          const rows = [...s.rows];
          [rows[i], rows[j]] = [rows[j], rows[i]];
          return { ...s, rows };
        }),
      ),
    [change],
  );
  const duplicateRow = useCallback(
    (secId: string, rowId: string) =>
      change((prev) =>
        prev.map((s) => {
          if (s.id !== secId) return s;
          const i = s.rows.findIndex((r) => r.id === rowId);
          if (i < 0) return s;
          const rows = [...s.rows];
          rows.splice(i + 1, 0, { ...s.rows[i], id: newId("row") });
          return { ...s, rows };
        }),
      ),
    [change],
  );
  const removeRow = useCallback(
    (secId: string, rowId: string) => change((prev) => prev.map((s) => (s.id === secId ? { ...s, rows: s.rows.filter((r) => r.id !== rowId) } : s))),
    [change],
  );
  const issues = useMemo(() => findIssues(name, sections, needs), [name, sections, needs]);
  const tagText = useMemo(
    () =>
      sections
        .flatMap((s) => s.rows)
        .filter((r) => r.tag && r.rowKind !== "label" && r.rowKind !== "check")
        .map((r) => `${r.tag}=${r.parameter}`)
        .join("|"),
    [sections]
  );
  const errors = issues.filter((i) => i.level === "error");
  const rowIssueText = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of issues) if (i.rowId && i.level === "error" && !m.has(i.rowId)) m.set(i.rowId, i.text);
    return m;
  }, [issues]);
  const pointCount = templatePointCount({ sections });

  const unchanged = isEdit && snapshot() === opened.current;
  const save = async () => {
    if (saving || errors.length || unchanged) return;
    const id = isEdit
      ? source!.id
      : nextSequentialId(
          "TPL-",
          db.templates.map((t) => t.id),
        );
    const draft: api.TemplateDraft = {
      id,
      name: name.trim(),
      archetype,
      typeId,
      subtypeId,
      make: make.trim() || "Universal",
      model: model.trim() || "All Models",
      procedureId: procedureId || undefined,
      recommendedStandardId: undefined,
      standardNeeds: needs.length ? needs : undefined,
      minutesPerUnit,
      canBeSealed: archetype === "Dimensional" && canBeSealed ? true : undefined,
      sections: sections.map((s) => ({ ...s, functionName: s.functionName.trim() })),
    };
    setSaving(true);
    try {
      const saved = await withToast(
        api.saveTemplate(
          draft,
          !isEdit,
          isEdit ? revisionNote : revisionNote || (mode?.kind === "copy" ? `Copied from ${source!.name} Rev ${source!.revision}` : undefined),
        ),
        isEdit ? `Saved as Rev ${source!.revision + 1}` : "Sheet created",
      );
      opened.current = snapshot();
      onSaved?.(saved);
      onClose();
    } catch {
      // The toast shows the error; the designer stays open with everything in it.
    } finally {
      setSaving(false);
    }
  };

  if (!mode) return null;
  const title = isEdit ? `Edit ${source!.name}` : mode.kind === "copy" ? `Copy of ${source!.name}` : "New calibration sheet";

  return (
    <Modal open onRequestClose={requestClose} size="full" labelledBy="designer-title">
      {/* Header with steps */}
      <div className="px-6 py-3 bg-zinc-900 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <h2 id="designer-title" className="text-sm font-semibold text-zinc-100 truncate">
            {title}
          </h2>
          {isEdit && (
            <span className="text-[0.75rem] font-mono text-zinc-500">
              Rev {source!.revision} → saves as Rev {source!.revision + 1}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 text-xs">
          {STEPS.map((label, i) => (
            <button
              key={label}
              type="button"
              onClick={() => setStep(i)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg cursor-pointer ${
                step === i ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"
              }`}
            >
              <span className={`w-4 h-4 rounded-full text-[0.6875rem] flex items-center justify-center ${step === i ? "bg-white/20" : "bg-zinc-800"}`}>
                {i + 1}
              </span>
              {label}
              {label === "Review" && errors.length > 0 && <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={requestClose}
          className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 text-xs">
        {/* ---------------- Step 1: details ---------------- */}
        {step === 0 && (
          <div className="max-w-6xl mx-auto space-y-6">
            {!isEdit && (
              <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/80 space-y-3">
                <span className="block font-semibold text-zinc-200">Start from</span>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {(
                    [
                      ["blank", "Blank", "An empty section to fill in."],
                      ["preset", "Preset for the type", "Units, tolerance and first section for the type below."],
                      ["copy", "Copy of a sheet", "All the sections and points of an existing sheet."],
                    ] as const
                  ).map(([k, label, hint]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => void applyStart(k)}
                      className={`text-left p-3 rounded-lg border cursor-pointer ${
                        startFrom === k ? "border-indigo-500 bg-indigo-500/10" : "border-zinc-800 hover:border-zinc-700"
                      }`}
                    >
                      <span className="flex items-center gap-1.5 font-medium text-zinc-100">
                        {startFrom === k && <Check className="w-3.5 h-3.5 text-indigo-400" />} {label}
                      </span>
                      <span className="text-zinc-500">{hint}</span>
                    </button>
                  ))}
                </div>
                {startFrom === "copy" && (
                  <Field label="Sheet to copy">
                    <Select
                      value={copyFromId}
                      onChange={async (e) => {
                        const id = e.target.value;
                        if (await applyStart("copy", archetype, id)) setCopyFromId(id);
                      }}
                    >
                      <option value="">Choose a sheet…</option>
                      {copyable.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} — {t.make} {t.model} (Rev {t.revision})
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <Field label="Sheet name" required>
                  <TextInput
                    autoFocus
                    value={name}
                    placeholder="Fills in from the make, model and sub-discipline"
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameAuto(!e.target.value.trim());
                    }}
                  />
                </Field>
              </div>
              <Field label="Discipline" hint="Sets the units and first section for a preset sheet.">
                <ListPicker
                  value={typeId}
                  options={types.map((t) => ({ id: t.id, label: `${t.name}${t.active === false ? " (retired)" : ""}` }))}
                  onChange={(id) => identity({ typeId: id, subtypeId: getState().taxonomy.find((t) => t.id === id)?.subtypes.find((x) => x.active !== false)?.id ?? "" })}
                  newLabel="type"
                  onCreate={(n) => api.ensureEquipmentType(n)}
                />
              </Field>
              <Field label="Sub-discipline">
                <ListPicker
                  value={subtypeId}
                  options={subtypes.map((x) => ({ id: x.id, label: `${x.name}${x.active === false ? " (retired)" : ""}` }))}
                  onChange={(id) => identity({ subtypeId: id })}
                  newLabel={`subtype of ${typeName || "this type"}`}
                  onCreate={(n) => api.ensureSubtype(typeId, n)}
                  disabled={!typeId}
                />
              </Field>
              <MakeModelFields
                make={make}
                model={model}
                onMake={(x) => identity({ make: x })}
                onModel={(x) => identity({ model: x })}
                allowAny
                makeHint='Blank or "Universal" fits any make.'
                modelHint='Blank or "All Models" fits every model in the subtype.'
              />
              <Field
                label="Time per unit (minutes)"
                hint={
                  actual
                    ? `Recent runs took about ${formatMinutes(actual.avg)} of data entry (${actual.runs} run${actual.runs === 1 ? "" : "s"}).`
                    : "Bench time for one unit. Planning adds these up to fill a day."
                }
              >
                <OptionalNumericInput value={minutesPerUnit} onChange={setMinutesPerUnit} positive placeholder="e.g. 45" ariaLabel="Time per unit in minutes" className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500 font-mono" />
              </Field>
              {archetype === "Dimensional" && (
                <label className="md:col-span-3 flex items-start gap-2 p-3 rounded-lg bg-zinc-900/60 border border-zinc-800 cursor-pointer">
                  <input type="checkbox" checked={canBeSealed} onChange={(e) => setCanBeSealed(e.target.checked)} className="mt-0.5 accent-indigo-500" aria-label="Can be sealed" />
                  <span>
                    <span className="block text-zinc-100">Can be sealed after calibration</span>
                    <span className="block text-zinc-500">The run offers "Seal it". A sealed gauge's due date waits until it's opened; it comes due if it stays sealed past the Sealed gauge time in Settings.</span>
                  </span>
                </label>
              )}
              <div className="md:col-span-3">
                <StandardNeedsEditor needs={needs} onChange={setNeeds} sectionNames={sections.map((x) => x.functionName.trim())} />
              </div>
              <div className="md:col-span-3 space-y-1.5">
                <span className="block text-xs font-medium text-zinc-400">Procedure</span>
                <div className="flex items-center gap-3 px-3 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800">
                  <BookOpen className="w-4 h-4 text-indigo-400 shrink-0" />
                  {procedure ? (
                    <div className="min-w-0 flex-1">
                      <span className="block">
                        <span className="font-mono text-indigo-300">{procedure.number}</span>
                        <span className="text-zinc-500"> Rev {procedure.revision || "—"}</span>
                        {!procedure.active && <span className="text-amber-400"> (retired)</span>}
                        <span className="text-zinc-100"> · {procedure.title}</span>
                      </span>
                      {procedureSop ? (
                        <AttachmentLink attachment={procedureSop} />
                      ) : (
                        <span className="text-amber-400/80">No SOP file yet; add one from the list.</span>
                      )}
                    </div>
                  ) : (
                    <span className="flex-1 text-zinc-500">No procedure chosen.</span>
                  )}
                  <button
                    type="button"
                    onClick={() => setPickingProcedure(true)}
                    className="shrink-0 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer"
                  >
                    {procedure ? "Change" : "Choose procedure"}
                  </button>
                  {procedure && (
                    <button
                      type="button"
                      title="No procedure"
                      onClick={() => setProcedureId("")}
                      className="shrink-0 p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                      aria-label="Clear procedure"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
            {pickingProcedure && (
              <ProceduresModal
                selectedId={procedureId}
                onSelect={(id) => {
                  setProcedureId(id);
                  setPickingProcedure(false);
                }}
                onClose={() => setPickingProcedure(false)}
              />
            )}
            <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/80 space-y-2">
              <span className="block font-semibold text-zinc-200">Offered when calibrating</span>
              {fits.length ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-zinc-400">
                    {fits.length} active asset{fits.length === 1 ? "" : "s"}:
                  </span>
                  {fits.slice(0, 20).map((a) => (
                    <span key={a.id} title={`${a.manufacturer} ${a.model}`} className="px-1.5 py-0.5 rounded bg-zinc-800 font-mono text-indigo-300">
                      {a.id}
                    </span>
                  ))}
                  {fits.length > 20 && <span className="text-zinc-500">+{fits.length - 20} more</span>}
                </div>
              ) : (
                <p className="text-zinc-500">
                  No active assets match this make, model and subtype yet. It will still be listed for any asset in the subtype, after the closer
                  matches.
                </p>
              )}
              {sameModelSheet && (
                <p className="flex items-start gap-1.5 text-amber-300">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />"{sameModelSheet.name}" already covers {sameModelSheet.make}{" "}
                  {sameModelSheet.model}. The run will list both; retire one if this replaces it.
                </p>
              )}
            </div>
          </div>
        )}

        {/* ---------------- Step 2: points ---------------- */}
        {step === 1 && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-zinc-400">
                {sections.length} section{sections.length === 1 ? "" : "s"} · {pointCount} point{pointCount === 1 ? "" : "s"}. Limits update as you
                type the tolerance spec, e.g. <span className="font-mono text-amber-300">0.05%rdg + 0.002</span>,{" "}
                <span className="font-mono text-amber-300">0.02%FS</span> or <span className="font-mono text-amber-300">0.0002</span>.
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!history.length}
                  onClick={undo}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" /> Undo
                </button>
                <button
                  type="button"
                  onClick={addSection}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-indigo-400" /> Add section
                </button>
              </div>
            </div>

            {sections.map((sec, si) => (
              <div key={sec.id} className="rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-hidden">
                <div className="px-3 py-2 bg-zinc-900 border-b border-zinc-800 flex flex-wrap items-center gap-2">
                  <div className="flex">
                    <button
                      type="button"
                      disabled={si === 0}
                      onClick={() => moveSection(sec.id, -1)}
                      className="p-1 text-zinc-500 hover:text-zinc-200 disabled:opacity-30 cursor-pointer"
                      aria-label="Move section up"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={si === sections.length - 1}
                      onClick={() => moveSection(sec.id, 1)}
                      className="p-1 text-zinc-500 hover:text-zinc-200 disabled:opacity-30 cursor-pointer"
                      aria-label="Move section down"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    value={sec.functionName}
                    placeholder="Section name, e.g. DC Voltage"
                    aria-label="Section name"
                    onChange={(e) => renameSection(sec.id, e.target.value)}
                    className="w-72 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 font-semibold text-zinc-100 placeholder:text-zinc-600 placeholder:font-normal"
                  />
                  <span className="text-zinc-500">{sec.rows.filter((r) => r.rowKind !== "label").length} rows</span>
                  <div className="ml-auto flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setUutFor(uutFor === sec.id ? null : sec.id)}
                      title="What the unit under test adds to MU: how it's read, repeatability and other factors"
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg cursor-pointer ${uutFor === sec.id ? "bg-indigo-500/20 text-indigo-200" : "bg-zinc-800 hover:bg-zinc-700 text-zinc-200"}`}
                    >
                      <Sigma className="w-3.5 h-3.5" /> Unit MU{sec.uut?.factors?.length ? ` (${sec.uut.factors.length})` : ""}
                    </button>
                    <button
                      type="button"
                      onClick={() => setGenFor(sec.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                    >
                      <Wand2 className="w-3.5 h-3.5" /> Add points
                    </button>
                    <button
                      type="button"
                      onClick={() => addRow(sec.id, "datapoint")}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Row
                    </button>
                    <button
                      type="button"
                      onClick={() => addRow(sec.id, "check")}
                      title="A pass/fail check, e.g. display segments, ratchet works, no visible damage"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sky-300 cursor-pointer"
                    >
                      <ListChecks className="w-3.5 h-3.5" /> Check
                    </button>
                    <button
                      type="button"
                      onClick={() => addRow(sec.id, "input")}
                      title="A value written down but not judged, used by formulas: wire size, pitch, temperature"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                    >
                      <PencilLine className="w-3.5 h-3.5" /> Value
                    </button>
                    <button
                      type="button"
                      onClick={() => setCalcFor(sec.id)}
                      title="Worked out from other rows by a formula, e.g. thread plug pitch diameter"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-violet-300 cursor-pointer"
                    >
                      <Calculator className="w-3.5 h-3.5" /> Calculated
                    </button>
                    <button
                      type="button"
                      onClick={() => addRow(sec.id, "label")}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-amber-300 cursor-pointer"
                    >
                      <Tag className="w-3.5 h-3.5" /> Label
                    </button>
                    <button
                      type="button"
                      disabled={!sec.rows.some((r) => r.rowKind === "datapoint")}
                      onClick={() => setBulkFor(sec.id)}
                      title="Set the spec, resolution, units… for every point in this section"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" /> Set for all
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicateSection(sec.id)}
                      title="Duplicate section"
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                      aria-label="Duplicate section"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeSection(sec)}
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer"
                      aria-label="Delete section"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {uutFor === sec.id && <UutEditor value={sec.uut ?? {}} onChange={(u) => setSectionUut(sec.id, u)} />}

                {sec.rows.length === 0 ? (
                  <div className="px-4 py-5 text-center text-zinc-500">
                    No points yet. Use <span className="text-indigo-300">Add points</span> for a range, list or pin set, or{" "}
                    <span className="text-zinc-300">Row</span> for one.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[68rem]">
                      <thead className="bg-zinc-950/90 text-zinc-500 text-[0.75rem]">
                        <tr>
                          <th className="w-24" />
                          <th className="px-1.5 py-1.5 text-left font-medium">Point</th>
                          <th className="px-1.5 py-1.5 text-right font-medium w-24" title="The value applied or measured, shown at the point's resolution">
                            Nominal
                          </th>
                          <th className="px-1.5 py-1.5 text-left font-medium w-16">Unit</th>
                          <th
                            className="px-1.5 py-1.5 text-left font-medium w-28"
                            title="Expected reading from the applied value, e.g. 4 + x*16/100. Blank = type it."
                          >
                            Output formula
                          </th>
                          <th className="px-1.5 py-1.5 text-right font-medium w-24">Expected</th>
                          <th className="px-1.5 py-1.5 text-left font-medium w-16">Unit</th>
                          <th className="px-1.5 py-1.5 text-right font-medium w-20" title="Used by %FS specs.">
                            Full scale
                          </th>
                          <th className="px-1.5 py-1.5 text-left font-medium w-52" title="± both ways, + plus only, − minus only, then the spec">
                            Tolerance
                          </th>
                          <th className="px-1.5 py-1.5 text-right font-medium w-40">Limits</th>
                          <th
                            className="px-1.5 py-1.5 text-right font-medium w-20"
                            title="Resolution for this point in the output unit. Blank = the asset's."
                          >
                            Resolution
                          </th>
                          <th className="w-8" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/60">
                        {sec.rows.map((row, ri) => (
                          <DesignerRow
                            key={row.id}
                            secId={sec.id}
                            row={row}
                            isFirst={ri === 0}
                            isLast={ri === sec.rows.length - 1}
                            bad={rowIssueText.get(row.id)}
                            notesOpen={openNotes.has(row.id)}
                            onUpdate={updateRow}
                            onMove={moveRow}
                            onDuplicate={duplicateRow}
                            onRemove={removeRow}
                            onToggleNotes={toggleNotes}
                            tags={tagText}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
            {sections.length === 0 && (
              <div className="p-6 text-center text-zinc-500 rounded-xl border border-zinc-800">No sections. Add one to start.</div>
            )}
          </div>
        )}

        {/* ---------------- Step 3: review ---------------- */}
        {step === 2 && (
          <div className="grid grid-cols-1 xl:grid-cols-[20rem_minmax(0,1fr)] gap-6">
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/80 space-y-1.5">
                <h3 className="text-sm font-semibold text-zinc-100">{name || "Untitled sheet"}</h3>
                <p className="text-zinc-400">
                  {make.trim() || "Universal"} · <span className="font-mono">{model.trim() || "All Models"}</span>
                </p>
                <p className="text-zinc-400">
                  {db.taxonomy.find((t) => t.id === typeId)?.name} → {subtypes.find((s) => s.id === subtypeId)?.name}
                </p>
                <p className="text-zinc-400">
                  {procedure ? `${procedure.number} Rev ${procedure.revision || "—"} · ${procedure.title}` : "No procedure"}
                  {procedureSop && ` · SOP: ${procedureSop.fileName}`}
                </p>
                <p className="text-zinc-400">
                  Standards: {needs.length ? needs.map((n) => `${needLabel(db, n)}${n.accuracy ? ` (${n.accuracy})` : ""}`).join(", ") : "any"}
                </p>
                <p className="text-zinc-200 pt-1">
                  {sections.length} section{sections.length === 1 ? "" : "s"} · {pointCount} point{pointCount === 1 ? "" : "s"}
                </p>
              </div>

              {issues.length > 0 ? (
                <div className="p-3 rounded-xl border border-zinc-800 space-y-1.5 max-h-72 overflow-y-auto">
                  {issues.map((i, k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => i.sectionId && setStep(1)}
                      className={`w-full text-left flex items-start gap-1.5 cursor-pointer ${i.level === "error" ? "text-rose-300" : "text-amber-300"}`}
                    >
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" /> {i.text}
                    </button>
                  ))}
                  {errors.length > 0 && <p className="text-zinc-500 pt-1">Fix the red items to save.</p>}
                </div>
              ) : (
                <p className="flex items-center gap-1.5 text-emerald-300">
                  <Check className="w-3.5 h-3.5" /> No problems found.
                </p>
              )}

              <Field
                label={isEdit ? "What changed in this revision?" : "Note (optional)"}
                hint={isEdit ? `Kept with Rev ${source!.revision + 1}. Records already made stay on Rev ${source!.revision}.` : undefined}
              >
                <TextInput
                  value={revisionNote}
                  placeholder={isEdit ? "e.g., Added 1000 V point" : ""}
                  onChange={(e) => setRevisionNote(e.target.value)}
                />
              </Field>
            </div>
            <div className="space-y-2">
              <span className="block font-semibold text-zinc-300">Preview: what the technician sees during a run</span>
              <SheetPreview sections={sections} />
            </div>
          </div>
        )}
      </div>

      {/* ---------------- Add points panel ---------------- */}
      <datalist id="designer-units">
        {unitOptions.map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>
      {bulkFor && (
        <BulkSetPanel
          section={sections.find((s) => s.id === bulkFor)}
          onClose={() => setBulkFor(null)}
          onApply={(patch) => {
            bulkApply(bulkFor, patch);
            setBulkFor(null);
          }}
        />
      )}
      {calcFor && (
        <CalcPicker
          sections={sections}
          onClose={() => setCalcFor(null)}
          onPick={(formula, nm, missing) => {
            for (const m of missing) addRow(calcFor, "input", { tag: m.tag, parameter: m.name });
            addRow(calcFor, "calc", { formula, parameter: nm, ...(formula ? { tag: undefined } : {}) });
            setCalcFor(null);
          }}
        />
      )}
      {genFor && (
        <PointGenerator
          section={sections.find((s) => s.id === genFor)}
          archetype={archetype}
          onClose={() => setGenFor(null)}
          onAdd={(rows) => {
            change((prev) => prev.map((s) => (s.id === genFor ? { ...s, rows: [...s.rows, ...rows] } : s)));
            setGenFor(null);
          }}
        />
      )}

      <div className="px-6 py-3 border-t border-zinc-800 flex items-center justify-between gap-2 text-xs shrink-0">
        <button
          type="button"
          onClick={requestClose}
          className="px-4 py-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
        >
          Cancel
        </button>
        <div className="flex gap-2">
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep(step - 1)}
              className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
            >
              Back
            </button>
          )}
          {step < 2 ? (
            <button
              type="button"
              onClick={() => setStep(step + 1)}
              className="px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
            >
              Next: {STEPS[step + 1]}
            </button>
          ) : (
            <button
              type="button"
              disabled={saving || errors.length > 0 || unchanged}
              title={unchanged ? "Nothing has changed yet" : undefined}
              onClick={() => void save()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> {isEdit ? `Save as Rev ${source!.revision + 1}` : "Save sheet"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------
// One row of the points table. Memoized so typing in one row doesn't redraw the other hundreds.
// ---------------------------------------------------------------------------------------------

interface RowProps {
  secId: string;
  row: TemplateRow;
  isFirst: boolean;
  isLast: boolean;
  bad?: string;
  notesOpen: boolean;
  onUpdate: (secId: string, rowId: string, patch: Partial<TemplateRow>, field: string) => void;
  onMove: (secId: string, rowId: string, dir: -1 | 1) => void;
  onDuplicate: (secId: string, rowId: string) => void;
  onRemove: (secId: string, rowId: string) => void;
  onToggleNotes: (rowId: string) => void;
  /** Every tag on the sheet with its row's name, "M=Over wires|W=Wire size", for formula checks. */
  tags: string;
}

/** The next free single-letter-ish tag: A, B, … Z, A1, B1… */
function nextTag(sections: SheetSection[]): string {
  const used = new Set(sections.flatMap((s) => s.rows.map((r) => (r.tag ?? "").toLowerCase())).filter(Boolean));
  for (let n = 0; n < 50; n++)
    for (const c of "ABCDEFGHJKLMNPQRSTUVXYZ") {
      const t = n ? `${c}${n}` : c;
      if (!used.has(t.toLowerCase())) return t;
    }
  return `T${used.size + 1}`;
}

const KIND_BADGE: Record<string, { label: string; cls: string }> = {
  check: { label: "Check", cls: "text-sky-300 border-sky-500/40 bg-sky-500/10" },
  input: { label: "Value", cls: "text-zinc-200 border-zinc-600 bg-zinc-800/60" },
  calc: { label: "Calc", cls: "text-violet-300 border-violet-500/40 bg-violet-500/10" },
};

/** Check, entered-value and calculated rows: their own simpler layout on one line. */
function SpecialRow({
  secId,
  row,
  actions,
  bad,
  notesOpen,
  onUpdate,
  onToggleNotes,
  tags,
}: {
  secId: string;
  row: TemplateRow;
  actions: React.ReactNode;
  bad?: string;
  notesOpen: boolean;
  onUpdate: RowProps["onUpdate"];
  onToggleNotes: (id: string) => void;
  tags: string;
}) {
  const cell = "h-7 px-1.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-100";
  const badge = KIND_BADGE[row.rowKind];
  const known = Object.fromEntries(
    tags
      .split("|")
      .filter(Boolean)
      .map((x) => [x.split("=")[0], 1])
  );
  const test = row.rowKind === "calc" && row.formula?.trim() ? evaluateFormula(row.formula, known) : null;
  const tol = row.rowKind === "calc" && row.toleranceSpec.trim() ? evaluateToleranceFormula(row.toleranceSpec, row.outputNominal, row.fullScale, row.outputUnit) : null;
  const lim = tol && !tol.error ? toleranceLimits(row.outputNominal, tol.value, row.resolution, row.toleranceDirection) : null;
  const up = (patch: Partial<TemplateRow>, field: string) => onUpdate(secId, row.id, patch, field);
  const tagBox = (
    <input
      value={row.tag ?? ""}
      aria-label="Tag"
      title="Short name formulas use for this row"
      placeholder="Tag"
      onChange={(e) => up({ tag: e.target.value.replace(/[^A-Za-z0-9_]/g, "") || undefined }, "tag")}
      className={`${cell} w-16 font-mono text-violet-300`}
    />
  );
  return (
    <>
      <tr className={bad ? "bg-rose-500/5" : row.rowKind === "check" ? "bg-sky-500/[0.03]" : row.rowKind === "calc" ? "bg-violet-500/[0.04]" : ""}>
        {actions}
        <td colSpan={10} className="px-1.5 py-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`px-1.5 py-0.5 rounded border text-[0.6875rem] font-medium ${badge.cls}`}>{badge.label}</span>
            <input
              value={row.parameter}
              aria-label="Row name"
              placeholder={row.rowKind === "check" ? "What to check, e.g. Display segments all light" : row.rowKind === "input" ? "e.g. Wire size" : "e.g. Pitch diameter"}
              onChange={(e) => up({ parameter: e.target.value }, "parameter")}
              className={`${cell} flex-1 min-w-[14rem]`}
            />
            {row.rowKind === "check" && <span className="text-zinc-500">Recorded as Pass, Fail or N/A.</span>}
            {row.rowKind === "input" && (
              <>
                {tagBox}
                <span className="text-zinc-500">Preset</span>
                <OptionalNumericInput
                  value={row.presetValue}
                  placeholder="typed in run"
                  ariaLabel="Preset value"
                  onChange={(n) => up({ presetValue: n }, "presetValue")}
                  className={`${cell} w-28 text-right font-mono`}
                />
                <input value={row.outputUnit} list="designer-units" aria-label="Unit" placeholder="unit" onChange={(e) => up({ outputUnit: e.target.value }, "outputUnit")} className={`${cell} w-16 font-mono text-zinc-300`} />
              </>
            )}
            {row.rowKind === "calc" && (
              <>
                {tagBox}
                <span className="text-zinc-500">=</span>
                <input
                  value={row.formula ?? ""}
                  aria-label="Formula"
                  placeholder="e.g. M - 3*W + 0.866025*P"
                  title={test?.error ?? "Use other rows' tags, numbers, + − * / ^, sqrt(), avg(), range(), min(), max(), sin(rad(x))…"}
                  onChange={(e) => up({ formula: e.target.value }, "formula")}
                  className={`${cell} w-72 font-mono ${test?.error || !row.formula?.trim() ? "border-rose-500/70 text-rose-300" : "text-violet-200"}`}
                />
                <input value={row.outputUnit} list="designer-units" aria-label="Unit" placeholder="unit" onChange={(e) => up({ outputUnit: e.target.value }, "outputUnit")} className={`${cell} w-16 font-mono text-zinc-300`} />
                <span className="text-zinc-500">Nominal</span>
                <NumericInput value={row.outputNominal} onChange={(n) => up({ outputNominal: n }, "outputNominal")} className={`${cell} w-24 text-right font-mono`} />
                <DirectionSelect value={row.toleranceDirection} onChange={(d) => up({ toleranceDirection: d }, "toleranceDirection")} />
                <input
                  value={row.toleranceSpec}
                  aria-label="Tolerance spec"
                  placeholder="tolerance (blank = not judged)"
                  onChange={(e) => up({ toleranceSpec: e.target.value }, "toleranceSpec")}
                  className={`${cell} w-44 font-mono ${tol?.error ? "border-rose-500/70 text-rose-300" : "text-amber-300"}`}
                />
                <span className="font-mono text-emerald-300 whitespace-nowrap">{lim ? `${lim.lowText} – ${lim.highText}` : ""}</span>
                <OptionalNumericInput
                  value={row.resolution}
                  positive
                  placeholder="asset"
                  ariaLabel="Resolution"
                  onChange={(n) => up({ resolution: n }, "resolution")}
                  className={`${cell} w-20 text-right font-mono placeholder:text-zinc-600`}
                />
              </>
            )}
          </div>
        </td>
        <td className="px-1 py-1">
          <button
            type="button"
            title={row.instructions || "Add an instruction for this row"}
            onClick={() => onToggleNotes(row.id)}
            className={`p-1 rounded cursor-pointer ${row.instructions ? "text-indigo-400" : "text-zinc-600 hover:text-zinc-300"}`}
            aria-label="Instructions"
          >
            <Info className="w-3.5 h-3.5" />
          </button>
        </td>
      </tr>
      {(notesOpen || bad) && (
        <tr className={bad ? "bg-rose-500/5" : ""}>
          <td />
          <td colSpan={11} className="px-1.5 pb-2 space-y-1">
            {bad && <p className="text-rose-300">{bad}</p>}
            {notesOpen && (
              <input
                autoFocus
                value={row.instructions ?? ""}
                placeholder="Instruction the technician sees on this row"
                onChange={(e) => up({ instructions: e.target.value }, "instructions")}
                className={`${cell} w-full`}
              />
            )}
          </td>
        </tr>
      )}
    </>
  );
}

/** Picks a ready-made formula (or a blank one); adds Value rows for any tags the sheet doesn't have yet. */
function CalcPicker({ sections, onClose, onPick }: { sections: SheetSection[]; onClose: () => void; onPick: (formula: string, name: string, missing: { tag: string; name: string }[]) => void }) {
  useEscapeLayer(onClose);
  const have = new Set(sections.flatMap((s) => s.rows.map((r) => (r.tag ?? "").toLowerCase())).filter(Boolean));
  const pick = (formula: string, name: string, tagsText: string) => {
    const names: Record<string, string> = {};
    for (const part of tagsText.split(/[;,]/)) {
      const m = /^\s*([A-Za-z0-9_, ]+?)\s*=\s*(.+)$/.exec(part);
      if (m) for (const t of m[1].split(/[ ,]+/)) if (t) names[t.toLowerCase()] = m[2].trim();
    }
    const missing = formulaRefs(formula)
      .filter((t) => !have.has(t.toLowerCase()))
      .map((t) => ({ tag: t, name: names[t.toLowerCase()] ? names[t.toLowerCase()][0].toUpperCase() + names[t.toLowerCase()].slice(1) : t }));
    onPick(formula, name, missing);
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-[36rem] max-h-[80vh] overflow-y-auto rounded-xl bg-zinc-900 border border-zinc-700 shadow-2xl p-4 space-y-3 text-xs" role="dialog" aria-label="Add a calculated row">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-100">Add a calculated row</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-zinc-400">Pick a formula to start from. Rows it needs that the sheet doesn't have yet are added as Value rows; change any of them to measured points after.</p>
        <div className="space-y-1.5">
          {FORMULA_EXAMPLES.map((ex) => (
            <button key={ex.label} type="button" onClick={() => pick(ex.formula, ex.label.replace(/ \(.*\)$/, ""), ex.tags)} className="w-full text-left p-2.5 rounded-lg border border-zinc-800 hover:border-violet-500/50 hover:bg-violet-500/5 cursor-pointer space-y-0.5">
              <span className="block font-medium text-zinc-100">{ex.label}</span>
              <span className="block font-mono text-violet-300">{ex.formula}</span>
              <span className="block text-zinc-500">{ex.tags}</span>
              {ex.note && <span className="block text-amber-300/80">{ex.note}</span>}
            </button>
          ))}
          <button type="button" onClick={() => onPick("", "", [])} className="w-full text-left p-2.5 rounded-lg border border-dashed border-zinc-700 hover:border-zinc-500 cursor-pointer text-zinc-300">
            Blank calculated row (write your own formula)
          </button>
        </div>
      </div>
    </div>
  );
}

const DesignerRow = memo(function DesignerRow({
  secId,
  row,
  isFirst,
  isLast,
  bad,
  notesOpen,
  onUpdate,
  onMove,
  onDuplicate,
  onRemove,
  onToggleNotes,
  tags,
}: RowProps) {
  const actions = (
    <td className="px-1.5 py-1 whitespace-nowrap">
      <button
        type="button"
        disabled={isFirst}
        onClick={() => onMove(secId, row.id, -1)}
        className="p-1 text-zinc-600 hover:text-zinc-200 disabled:opacity-30 cursor-pointer"
        aria-label="Move up"
      >
        <ArrowUp className="w-3 h-3" />
      </button>
      <button
        type="button"
        disabled={isLast}
        onClick={() => onMove(secId, row.id, 1)}
        className="p-1 text-zinc-600 hover:text-zinc-200 disabled:opacity-30 cursor-pointer"
        aria-label="Move down"
      >
        <ArrowDown className="w-3 h-3" />
      </button>
      <button
        type="button"
        onClick={() => onDuplicate(secId, row.id)}
        className="p-1 text-zinc-600 hover:text-zinc-200 cursor-pointer"
        aria-label="Duplicate row"
      >
        <Copy className="w-3 h-3" />
      </button>
      <button
        type="button"
        onClick={() => onRemove(secId, row.id)}
        className="p-1 text-zinc-600 hover:text-rose-400 cursor-pointer"
        aria-label="Delete row"
      >
        <Trash2 className="w-3 h-3" />
      </button>
    </td>
  );
  if (row.rowKind === "label") {
    return (
      <tr className="bg-amber-500/5">
        {actions}
        <td colSpan={11} className="px-1.5 py-1">
          <input
            value={row.parameter}
            placeholder="Label or break, e.g. Switch to 1000 V range"
            onChange={(e) => onUpdate(secId, row.id, { parameter: e.target.value }, "parameter")}
            className="w-full h-7 px-2 rounded bg-transparent border border-amber-500/30 text-amber-200 placeholder:text-amber-200/40"
          />
        </td>
      </tr>
    );
  }
  if (row.rowKind === "check" || row.rowKind === "input" || row.rowKind === "calc") {
    return <SpecialRow secId={secId} row={row} actions={actions} bad={bad} notesOpen={notesOpen} onUpdate={onUpdate} onToggleNotes={onToggleNotes} tags={tags} />;
  }
  const tol = evaluateToleranceFormula(row.toleranceSpec, row.outputNominal, row.fullScale, row.outputUnit);
  const lim = !tol.error && row.toleranceSpec.trim() ? toleranceLimits(row.outputNominal, tol.value, row.resolution, row.toleranceDirection) : null;
  const formula = row.outputFormula?.trim() ? evaluateDerivedOutputDetailed(row.outputFormula, row.inputNominal) : null;
  const cell = "w-full h-7 px-1.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-100";
  return (
    <>
      <tr className={bad ? "bg-rose-500/5" : ""}>
        {actions}
        <td className="px-1.5 py-1">
          <input
            value={row.parameter}
            placeholder="e.g. 10 V DC"
            onChange={(e) => onUpdate(secId, row.id, { parameter: e.target.value }, "parameter")}
            className={cell}
          />
        </td>
        <td className="px-1.5 py-1">
          <NumericInput
            value={row.inputNominal}
            resolution={row.resolution}
            ariaLabel="Nominal"
            onChange={(n) => onUpdate(secId, row.id, { inputNominal: n }, "inputNominal")}
            className={`${cell} text-right font-mono`}
          />
        </td>
        <td className="px-1.5 py-1">
          <input
            value={row.inputUnit}
            list="designer-units"
            onChange={(e) => onUpdate(secId, row.id, { inputUnit: e.target.value }, "inputUnit")}
            className={`${cell} font-mono text-zinc-300`}
          />
        </td>
        <td className="px-1.5 py-1">
          <input
            value={row.outputFormula ?? ""}
            placeholder="—"
            title={formula?.error ?? undefined}
            onChange={(e) => onUpdate(secId, row.id, { outputFormula: e.target.value }, "outputFormula")}
            className={`${cell} font-mono ${formula?.error ? "border-rose-500/70 text-rose-300" : "text-indigo-300"}`}
          />
        </td>
        <td className="px-1.5 py-1">
          <NumericInput
            readOnly={Boolean(formula)}
            value={row.outputNominal}
            resolution={row.resolution}
            onChange={(n) => onUpdate(secId, row.id, { outputNominal: n }, "outputNominal")}
            className={`${cell} text-right font-mono ${formula ? "text-indigo-300 bg-zinc-900/40 cursor-not-allowed" : ""}`}
          />
        </td>
        <td className="px-1.5 py-1">
          <input
            value={row.outputUnit}
            list="designer-units"
            onChange={(e) => onUpdate(secId, row.id, { outputUnit: e.target.value }, "outputUnit")}
            className={`${cell} font-mono text-zinc-300`}
          />
        </td>
        <td className="px-1.5 py-1">
          <OptionalNumericInput
            value={row.fullScale}
            placeholder="—"
            ariaLabel="Full scale"
            onChange={(n) => onUpdate(secId, row.id, { fullScale: n }, "fullScale")}
            className={`${cell} text-right font-mono`}
          />
        </td>
        <td className="px-1.5 py-1">
          <div className="flex gap-1">
            <DirectionSelect
              value={row.toleranceDirection}
              onChange={(d) => onUpdate(secId, row.id, { toleranceDirection: d }, "toleranceDirection")}
            />
            <input
              value={row.toleranceSpec}
              placeholder="e.g. 0.05%rdg + 0.002"
              aria-label="Tolerance spec"
              onChange={(e) => onUpdate(secId, row.id, { toleranceSpec: e.target.value }, "toleranceSpec")}
              className={`${cell} font-mono ${tol.error || !row.toleranceSpec.trim() ? "border-rose-500/70 text-rose-300" : "text-amber-300"}`}
            />
          </div>
        </td>
        <td className="px-1.5 py-1 text-right font-mono whitespace-nowrap">
          {lim ? (
            <span
              className="text-emerald-300"
              title={`${row.toleranceDirection === "+" ? "+" : row.toleranceDirection === "-" ? "−" : "±"}${tol.formatted} ${row.outputUnit}`}
            >
              {lim.lowText} – {lim.highText}
            </span>
          ) : (
            <span className="text-rose-400 font-sans" title={tol.error}>
              {row.toleranceSpec.trim() ? "Can't read spec" : "No spec"}
            </span>
          )}
        </td>
        <td className="px-1.5 py-1">
          <OptionalNumericInput
            value={row.resolution}
            positive
            placeholder="set it"
            ariaLabel="Resolution"
            onChange={(n) => onUpdate(secId, row.id, { resolution: n }, "resolution")}
            className={`${cell} text-right font-mono placeholder:text-zinc-600`}
          />
        </td>
        <td className="px-1 py-1">
          <button
            type="button"
            title={row.instructions || "Add an instruction for this point"}
            onClick={() => onToggleNotes(row.id)}
            className={`p-1 rounded cursor-pointer ${row.instructions ? "text-indigo-400" : "text-zinc-600 hover:text-zinc-300"}`}
            aria-label="Instructions"
          >
            <Info className="w-3.5 h-3.5" />
          </button>
        </td>
      </tr>
      {(notesOpen || bad) && (
        <tr className={bad ? "bg-rose-500/5" : ""}>
          <td />
          <td colSpan={11} className="px-1.5 pb-2 space-y-1">
            {bad && <p className="text-rose-300">{bad}</p>}
            {notesOpen && (
              <div className="flex gap-2">
                <input
                  autoFocus
                  value={row.instructions ?? ""}
                  placeholder="Instruction the technician sees on this point, e.g. Allow 10 s settling."
                  onChange={(e) => onUpdate(secId, row.id, { instructions: e.target.value }, "instructions")}
                  className={cell}
                />
                <input
                  value={row.tag ?? ""}
                  aria-label="Tag"
                  placeholder="Tag for formulas"
                  title="A short name calculated rows use for this reading, e.g. M or D1"
                  onChange={(e) => onUpdate(secId, row.id, { tag: e.target.value.replace(/[^A-Za-z0-9_]/g, "") || undefined }, "tag")}
                  className={`${cell} w-36 font-mono text-violet-300`}
                />
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
});

// ---------------------------------------------------------------------------------------------
// Add points panel (D5 step 4)
// Two choices: which values (range and step, a list, or one value), and how each is measured
// (once, at set positions such as a pin gauge's top/bottom/90°, or repeated N times).
// ---------------------------------------------------------------------------------------------

type ValueMode = "range" | "list" | "single";
type Pattern = "once" | "positions" | "repeat";
const PIN_POSITIONS = "Top, Bottom, 90° Top, 90° Bottom";

/** Decimal places typed in a number, so 0.0610 stays "0.0610" in point names. */
const typedDecimals = (t: string) => (t.trim().split(".")[1] ?? "").replace(/[^0-9]/g, "").length;

function PointGenerator({
  section,
  archetype,
  onClose,
  onAdd,
}: {
  section: SheetSection | undefined;
  archetype: SheetArchetype;
  onClose: () => void;
  onAdd: (rows: TemplateRow[]) => void;
}) {
  useEscapeLayer(onClose);
  const last = section ? [...section.rows].reverse().find((r) => r.rowKind === "datapoint") : undefined;
  const preset = PRESETS[archetype];
  const isDim = archetype === "Dimensional";
  const [valueMode, setValueMode] = useState<ValueMode>("range");
  const [pattern, setPattern] = useState<Pattern>(isDim ? "positions" : "once");
  const [start, setStart] = useState(isDim ? "0.061" : "0");
  const [end, setEnd] = useState(isDim ? "0.250" : "10");
  const [stepSize, setStepSize] = useState(isDim ? "0.001" : "2");
  const [list, setList] = useState(isDim ? "0.125, 0.250, 0.500" : "1, 5, 10");
  const [single, setSingle] = useState("10");
  const [positions, setPositions] = useState(PIN_POSITIONS);
  const [count, setCount] = useState("3");
  const [inUnit, setInUnit] = useState(last?.inputUnit ?? preset.inUnit);
  const [outUnit, setOutUnit] = useState(last?.outputUnit ?? preset.outUnit);
  const [formula, setFormula] = useState(last?.outputFormula ?? "");
  const [tol, setTol] = useState(last?.toleranceSpec ?? preset.tol);
  const [direction, setDirection] = useState<ToleranceDirection>(last?.toleranceDirection ?? "±");
  // Defaults to the section's existing full scale, so added points use the same %FS basis.
  const [fullScale, setFullScale] = useState(last?.fullScale !== undefined ? String(last.fullScale) : "");
  const [resolution, setResolution] = useState(last?.resolution !== undefined ? plainNumber(last.resolution) : "");
  const [suffix, setSuffix] = useState("");

  const posList = positions
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const perValue = pattern === "positions" ? posList.length : pattern === "repeat" ? Math.floor(Number(count)) : 1;

  const values = useMemo((): { values: number[]; decimals: number; error?: string } => {
    if (valueMode === "range") {
      const a = Number(start);
      const b = Number(end);
      const st = Math.abs(Number(stepSize));
      const decimals = Math.max(typedDecimals(start), typedDecimals(end), typedDecimals(stepSize));
      if (![a, b, st].every(Number.isFinite) || !start.trim() || !end.trim() || !stepSize.trim())
        return { values: [], decimals, error: "Enter a start, end and step." };
      if (st === 0) return { values: [], decimals, error: "The step can't be zero." };
      const n = Math.floor(Math.abs(b - a) / st + 1e-9) + 1;
      if (n > MAX_GENERATED) return { values: [], decimals, error: `That's ${n} values; the most at once is ${MAX_GENERATED}.` };
      const dir = b >= a ? 1 : -1;
      // start + i*step (not a running sum) so rounding doesn't build up; rounded to the typed decimals.
      return { values: Array.from({ length: n }, (_, i) => Number((a + dir * i * st).toFixed(Math.min(12, decimals)))), decimals };
    }
    if (valueMode === "single") {
      const v = Number(single);
      if (!single.trim() || !Number.isFinite(v)) return { values: [], decimals: 0, error: "Enter the value." };
      return { values: [v], decimals: typedDecimals(single) };
    }
    const tokens = list
      .split(/[\n,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const bad = tokens.find((t) => !Number.isFinite(Number(t)));
    if (bad) return { values: [], decimals: 0, error: `"${bad}" isn't a number.` };
    if (!tokens.length) return { values: [], decimals: 0, error: "Enter at least one value." };
    return { values: tokens.map(Number), decimals: Math.max(...tokens.map(typedDecimals)) };
  }, [valueMode, start, end, stepSize, list, single]);

  const patternError =
    pattern === "positions" && !posList.length
      ? "List at least one position."
      : pattern === "repeat" && !(perValue >= 1)
        ? "Repeat at least once."
        : undefined;
  const total = values.values.length * (perValue >= 1 ? perValue : 1);
  const tooMany = total > MAX_GENERATED ? `That makes ${total} points; the most at once is ${MAX_GENERATED}.` : undefined;
  const numberOrUndef = (t: string) => (t.trim() === "" || !Number.isFinite(Number(t)) ? undefined : Number(t));
  const resValue = numberOrUndef(resolution);
  const resError = resolution.trim() && !(resValue !== undefined && resValue > 0) ? "Resolution must be a number above zero." : undefined;

  const build = (): TemplateRow[] => {
    const fsTyped = numberOrUndef(fullScale);
    const autoFs = values.values.length ? Math.max(...values.values.map(Math.abs)) : undefined;
    const outFor = (x: number) => {
      if (!formula.trim()) return x;
      return Number(evaluateDerivedOutputDetailed(formula, x).value.toFixed(9));
    };
    const fmt = (x: number) => x.toFixed(Math.min(12, values.decimals));
    const name = (x: number) => `${fmt(x)}${inUnit ? ` ${inUnit}` : ""}${suffix}`;
    const row = (x: number, label: string, instructions = ""): TemplateRow => ({
      id: newId("row"),
      rowKind: "datapoint",
      parameter: label,
      inputNominal: x,
      inputUnit: inUnit,
      outputNominal: outFor(x),
      outputUnit: outUnit,
      outputFormula: formula,
      fullScale: fsTyped ?? (pattern === "positions" && isDim ? x : autoFs),
      toleranceSpec: tol,
      toleranceDirection: direction === "±" ? undefined : direction,
      resolution: resValue,
      instructions,
    });
    return values.values.flatMap((x) => {
      if (pattern === "positions") return posList.map((p) => row(x, `${name(x)} — ${p}`));
      if (pattern === "repeat") return Array.from({ length: perValue }, (_, i) => row(x, `${name(x)} #${i + 1}`));
      return [row(x, name(x))];
    });
  };

  const blocked = values.error ?? patternError ?? tooMany ?? resError;
  const rows = blocked ? [] : build();
  const formulaError = formula.trim() ? evaluateDerivedOutputDetailed(formula, 1).error : undefined;
  const tolCheck = rows[0] ? evaluateToleranceFormula(tol, rows[0].outputNominal, rows[0].fullScale, outUnit) : undefined;
  const lim = rows[0] && tolCheck && !tolCheck.error ? toleranceLimits(rows[0].outputNominal, tolCheck.value, rows[0].resolution, direction) : null;

  const seg = (active: boolean) =>
    `flex-1 px-2 py-1.5 rounded-md cursor-pointer ${active ? "bg-zinc-700 text-zinc-50" : "text-zinc-400 hover:text-zinc-200"}`;

  return (
    <div className="absolute inset-0 z-10 bg-black/40 flex justify-end text-xs" onClick={onClose}>
      <div
        className="w-[28rem] h-full bg-zinc-900 border-l border-zinc-800 p-5 overflow-y-auto space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-100">Add points to {section?.functionName || "this section"}</h3>
          <button type="button" onClick={onClose} className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2">
          <span className="block text-zinc-400">1. Values</span>
          <div className="flex gap-1 p-1 rounded-lg bg-zinc-950 border border-zinc-800">
            <button type="button" className={seg(valueMode === "range")} onClick={() => setValueMode("range")}>
              Range and step
            </button>
            <button type="button" className={seg(valueMode === "list")} onClick={() => setValueMode("list")}>
              List
            </button>
            <button type="button" className={seg(valueMode === "single")} onClick={() => setValueMode("single")}>
              One value
            </button>
          </div>
          {valueMode === "range" && (
            <div className="grid grid-cols-3 gap-2">
              <Field label="From">
                <TextInput inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} className="font-mono" />
              </Field>
              <Field label="To">
                <TextInput inputMode="decimal" value={end} onChange={(e) => setEnd(e.target.value)} className="font-mono" />
              </Field>
              <Field label="Step">
                <TextInput inputMode="decimal" value={stepSize} onChange={(e) => setStepSize(e.target.value)} className="font-mono" />
              </Field>
            </div>
          )}
          {valueMode === "list" && (
            <Field label="Values" hint="Separate with commas or new lines.">
              <TextInput value={list} onChange={(e) => setList(e.target.value)} className="font-mono" />
            </Field>
          )}
          {valueMode === "single" && (
            <Field label="Value">
              <TextInput inputMode="decimal" value={single} onChange={(e) => setSingle(e.target.value)} className="font-mono" />
            </Field>
          )}
        </div>

        <div className="space-y-2">
          <span className="block text-zinc-400">2. Each value is measured</span>
          <div className="flex gap-1 p-1 rounded-lg bg-zinc-950 border border-zinc-800">
            <button type="button" className={seg(pattern === "once")} onClick={() => setPattern("once")}>
              Once
            </button>
            <button type="button" className={seg(pattern === "positions")} onClick={() => setPattern("positions")}>
              At positions
            </button>
            <button type="button" className={seg(pattern === "repeat")} onClick={() => setPattern("repeat")}>
              Repeated
            </button>
          </div>
          {pattern === "positions" && (
            <Field label="Positions" hint="One point per position for each value. Comma separated.">
              <div className="flex gap-1.5">
                <TextInput value={positions} onChange={(e) => setPositions(e.target.value)} />
                {positions !== PIN_POSITIONS && (
                  <button
                    type="button"
                    onClick={() => setPositions(PIN_POSITIONS)}
                    className="shrink-0 px-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 cursor-pointer"
                    title="Pin gauge: top, bottom, rotated 90°"
                  >
                    Pin set
                  </button>
                )}
              </div>
            </Field>
          )}
          {pattern === "repeat" && (
            <Field label="Times each">
              <TextInput inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} className="font-mono w-24" />
            </Field>
          )}
        </div>

        <div className="space-y-2">
          <span className="block text-zinc-400">3. Units and limits</span>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Nominal unit">
              <TextInput value={inUnit} list="designer-units" onChange={(e) => setInUnit(e.target.value)} className="font-mono" />
            </Field>
            <Field label="Reading unit">
              <TextInput value={outUnit} list="designer-units" onChange={(e) => setOutUnit(e.target.value)} className="font-mono" />
            </Field>
            <div className="col-span-2 grid grid-cols-[auto_minmax(0,1fr)] gap-2">
              <Field label="Direction">
                <div className="flex gap-1 p-1 rounded-lg bg-zinc-950 border border-zinc-800 h-9 items-center">
                  {DIRECTIONS.map((d) => (
                    <button
                      key={d.value}
                      type="button"
                      title={d.title}
                      onClick={() => setDirection(d.value)}
                      className={`w-8 h-7 rounded-md font-mono cursor-pointer ${direction === d.value ? "bg-zinc-700 text-amber-300" : "text-zinc-400 hover:text-zinc-200"}`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="Tolerance spec">
                <TextInput
                  value={tol}
                  placeholder="e.g. 0.05%rdg + 0.002"
                  onChange={(e) => setTol(e.target.value)}
                  className={`font-mono ${tolCheck?.error ? "border-rose-500/70" : ""}`}
                />
              </Field>
            </div>
            <Field label="Resolution" hint="Fixed for these points. Blank = the asset's.">
              <TextInput
                inputMode="decimal"
                value={resolution}
                placeholder="asset's"
                onChange={(e) => setResolution(e.target.value)}
                className={`font-mono ${resError ? "border-rose-500/70" : ""}`}
              />
            </Field>
            <Field label="Full scale" hint={pattern === "positions" && isDim ? "Blank = each value." : "Blank = the largest value."}>
              <TextInput
                inputMode="decimal"
                value={fullScale}
                placeholder="auto"
                onChange={(e) => setFullScale(e.target.value)}
                className="font-mono"
              />
            </Field>
            <Field label="Add to each name" hint='e.g. " DC" or " (CW)"'>
              <TextInput value={suffix} onChange={(e) => setSuffix(e.target.value)} />
            </Field>
          </div>
          <Field label="Output formula" hint="Only when the reading differs from what's applied, e.g. 4 + x*16/100 for a 4–20 mA transmitter.">
            <TextInput
              value={formula}
              placeholder="—"
              onChange={(e) => setFormula(e.target.value)}
              className={`font-mono ${formulaError ? "border-rose-500/70" : ""}`}
            />
          </Field>
          {formulaError && <p className="text-rose-300">{formulaError}</p>}
          {tolCheck?.error && <p className="text-rose-300">Spec: {tolCheck.error}</p>}
        </div>

        <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 space-y-1">
          {blocked ? (
            <p className="text-rose-300">{blocked}</p>
          ) : (
            <>
              <p className="text-zinc-200">
                Adds {rows.length} point{rows.length === 1 ? "" : "s"}
                {perValue > 1 && ` (${values.values.length} value${values.values.length === 1 ? "" : "s"} × ${perValue})`}:
              </p>
              <p className="text-zinc-500 font-mono break-words">
                {rows
                  .slice(0, 5)
                  .map((r) => r.parameter)
                  .join(", ")}
                {rows.length > 5 && `, … ${rows[rows.length - 1].parameter}`}
              </p>
              {lim && (
                <p className="text-zinc-500">
                  First point limits:{" "}
                  <span className="font-mono text-emerald-300">
                    {lim.lowText} – {lim.highText}
                  </span>{" "}
                  {outUnit}
                  {resValue !== undefined && <> · resolution {resValue}</>}
                </p>
              )}
            </>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            disabled={!rows.length || Boolean(formulaError)}
            onClick={() => onAdd(rows)}
            className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
          >
            Add {rows.length || ""} point{rows.length === 1 ? "" : "s"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// "Set for all points" panel: one value for every point in a section
// ---------------------------------------------------------------------------------------------

type BulkField = "inputUnit" | "outputUnit" | "toleranceDirection" | "toleranceSpec" | "fullScale" | "resolution" | "outputFormula";
const BULK_FIELDS: [BulkField, string, string][] = [
  ["toleranceDirection", "Direction", ""],
  ["toleranceSpec", "Tolerance spec", "e.g. 0.0002"],
  ["resolution", "Resolution", "blank = the asset's"],
  ["fullScale", "Full scale", "blank = none"],
  ["inputUnit", "Nominal unit", ""],
  ["outputUnit", "Reading unit", ""],
  ["outputFormula", "Output formula", "blank = none"],
];

function BulkSetPanel({
  section,
  onClose,
  onApply,
}: {
  section: SheetSection | undefined;
  onClose: () => void;
  onApply: (patch: Partial<TemplateRow>, fields: BulkField[]) => void;
}) {
  useEscapeLayer(onClose);
  const first = section?.rows.find((r) => r.rowKind === "datapoint");
  const [on, setOn] = useState<Set<BulkField>>(new Set());
  const [vals, setVals] = useState<Record<BulkField, string>>({
    toleranceSpec: first?.toleranceSpec ?? "",
    toleranceDirection: first?.toleranceDirection ?? "±",
    resolution: first?.resolution !== undefined ? plainNumber(first.resolution) : "",
    fullScale: first?.fullScale !== undefined ? String(first.fullScale) : "",
    inputUnit: first?.inputUnit ?? "",
    outputUnit: first?.outputUnit ?? "",
    outputFormula: first?.outputFormula ?? "",
  });
  const n = section?.rows.filter((r) => r.rowKind === "datapoint").length ?? 0;
  const num = (t: string) => (t.trim() === "" || !Number.isFinite(Number(t)) ? undefined : Number(t));
  const bad =
    (on.has("resolution") && vals.resolution.trim() && !((num(vals.resolution) ?? 0) > 0) && "Resolution must be a number above zero.") ||
    (on.has("fullScale") && vals.fullScale.trim() && num(vals.fullScale) === undefined && "Full scale must be a number.") ||
    (on.has("outputFormula") && vals.outputFormula.trim() && evaluateDerivedOutputDetailed(vals.outputFormula, 1).error) ||
    "";

  return (
    <div className="absolute inset-0 z-10 bg-black/40 flex justify-end text-xs" onClick={onClose}>
      <div
        className="w-[24rem] h-full bg-zinc-900 border-l border-zinc-800 p-5 overflow-y-auto space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-100">
            Set for all {n} points in {section?.functionName || "this section"}
          </h3>
          <button type="button" onClick={onClose} className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="text-zinc-400">Tick what to change. Unticked fields stay as they are on each point. Undo puts it all back.</p>
        {BULK_FIELDS.map(([key, label, ph]) => (
          <div key={key} className="flex items-center gap-2">
            <input
              type="checkbox"
              className="accent-indigo-500"
              checked={on.has(key)}
              aria-label={`Change ${label}`}
              onChange={(e) =>
                setOn((s) => {
                  const next = new Set(s);
                  if (e.target.checked) next.add(key);
                  else next.delete(key);
                  return next;
                })
              }
            />
            <span className="w-28 text-zinc-300">{label}</span>
            {key === "toleranceDirection" ? (
              <DirectionSelect
                value={vals.toleranceDirection as ToleranceDirection}
                className="h-8 px-2"
                onChange={(d) => {
                  setVals((v) => ({ ...v, toleranceDirection: d }));
                  setOn((st) => new Set(st).add("toleranceDirection"));
                }}
              />
            ) : (
              <input
                value={vals[key]}
                placeholder={ph}
                list={key.endsWith("Unit") ? "designer-units" : undefined}
                onChange={(e) => {
                  setVals((v) => ({ ...v, [key]: e.target.value }));
                  setOn((s) => new Set(s).add(key));
                }}
                className="flex-1 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-zinc-100 placeholder:text-zinc-600 placeholder:font-sans"
              />
            )}
          </div>
        ))}
        {bad && <p className="text-rose-300">{bad}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            disabled={!on.size || !n || Boolean(bad)}
            onClick={() => {
              const patch: Partial<TemplateRow> = {};
              for (const k of on) {
                if (k === "resolution" || k === "fullScale") patch[k] = num(vals[k]);
                else if (k === "toleranceDirection")
                  patch.toleranceDirection = vals.toleranceDirection === "±" ? undefined : (vals.toleranceDirection as ToleranceDirection);
                else patch[k] = vals[k].trim();
              }
              onApply(patch, [...on]);
            }}
            className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
          >
            Apply to {n} point{n === 1 ? "" : "s"}
          </button>
        </div>
      </div>
    </div>
  );
}

const UUT_DISTRIBUTIONS: { value: Distribution; label: string }[] = [
  { value: "rectangular", label: "Rectangular (±limit)" },
  { value: "triangular", label: "Triangular" },
  { value: "normal", label: "Normal (std. deviation)" },
  { value: "u-shaped", label: "U-shaped" },
];

/**
 * A section's unit-under-test side of MU. The budget gives the CPU (standards and method); this
 * gives what the unit adds: its resolution (from the point or asset) read digitally or by eye,
 * and any other factors of this kind of unit. Each run works MU out from both.
 */
function UutEditor({ value, onChange }: { value: UutUncertainty; onChange: (u: UutUncertainty) => void }) {
  const factors = value.factors ?? [];
  const setF = (i: number, p: Partial<UutFactor>) => onChange({ ...value, factors: factors.map((f, j) => (j === i ? { ...f, ...p } : f)) });
  return (
    <div className="px-4 py-3 bg-indigo-500/5 border-b border-indigo-500/20 space-y-2.5 text-xs">
      <p className="text-zinc-400">
        MU at each point = k × √(CPU² + resolution² + these factors²). The CPU comes from the standard's uncertainty table (its budget); the unit under test's side is set here, for
        this kind of unit.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-zinc-300">Resolution is read</span>
        <select
          aria-label="Resolution readout"
          value={value.readout ?? "digital"}
          onChange={(e) => onChange({ ...value, readout: e.target.value as "digital" | "analog" })}
          className="h-7 px-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100"
        >
          <option value="digital">From a digital display (±½ digit, rectangular)</option>
          <option value="analog">From an analog scale by eye (±½ division, triangular)</option>
        </select>
      </div>
      {factors.map((f, i) => (
        <div key={f.id} className="flex flex-wrap items-center gap-2">
          <input aria-label="Factor name" value={f.name} placeholder="e.g. Repeatability, hysteresis, parallax" onChange={(e) => setF(i, { name: e.target.value })} className="w-64 h-7 px-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100" />
          <span className="text-zinc-500">±</span>
          <input aria-label="Factor value" value={f.value} placeholder="0.0001 or 0.02%rdg" onChange={(e) => setF(i, { value: e.target.value })} className="w-40 h-7 px-2 rounded bg-zinc-950 border border-zinc-800 font-mono text-zinc-100" />
          <select aria-label="Factor distribution" value={f.distribution} onChange={(e) => setF(i, { distribution: e.target.value as Distribution })} className="h-7 px-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100">
            {UUT_DISTRIBUTIONS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
          <button type="button" aria-label="Remove factor" onClick={() => onChange({ ...value, factors: factors.filter((_, j) => j !== i) })} className="p-1 text-zinc-500 hover:text-rose-300 cursor-pointer">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange({ ...value, factors: [...factors, { id: newId("uut"), name: "", value: "", distribution: "rectangular" }] })} className="text-indigo-300 hover:text-indigo-200 cursor-pointer">
        + Add a factor
      </button>
    </div>
  );
}
