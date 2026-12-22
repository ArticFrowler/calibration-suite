import React, { useMemo, useState } from "react";
import { FileText, Save, Trash2, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextArea, TextInput, Toggle } from "./ui/Field";
import { ListPicker } from "./ui/ListPicker";
import { useConfirm } from "./ui/Confirm";
import {
  AssetView,
  CalRequirement,
  DueDateStyle,
} from "../types/metrology";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { effectiveDueDateStyle } from "../data/views";
import { LocationPicker } from "./ui/LocationPicker";
import { AttachmentLink, FilePicker, PendingFileRow } from "./ui/FilePicker";
import { plainNumber } from "../utils/metrologyMath";
import { getState } from "../data/store";
import { nextDueDate, roundDueDateEarlier, todayLocal } from "../utils/dates";
import { newId, nextSequentialId } from "../utils/ids";
import { validateAsset } from "../utils/validation";
import { withToast } from "../utils/notify";
import { MakeModelFields } from "./MakeModelFields";
import { normalize, suggestedDescription } from "../utils/catalog";

/**
 * Add or edit an asset (B1). One form for both: pass `asset` to edit it.
 * All fields live in one state object and are checked by the shared field rules (C6).
 * Pickers end with "+ New …" so a department, owner, location or contractor can be added
 * without leaving the form (H1).
 */

const CAL_REQUIREMENTS: CalRequirement[] = [
  "Calibration required",
  "No calibration required",
  "Calibrate before use",
  "Limited calibration",
];
const STYLES: DueDateStyle[] = ["Exact day", "End of week", "End of month"];

interface Values {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  serial: string;
  typeId: string;
  subtypeId: string;
  departmentId: string;
  ownerPersonId: string;
  locationId: string;
  rfidTag: string;
  isStandard: boolean;
  resolutionValue: string;
  resolutionUnit: string;
  calRequirement: CalRequirement;
  limitedCalNote: string;
  calibrationProvider: "Internal" | "External";
  assignedContractorId: string;
  estimatedCost: string;
  accreditationsRequired: string[];
  intervalMonths: number;
  /** "" = use the subtype / Settings default. */
  dueDateStyle: DueDateStyle | "";
  dueDate: string;
}

interface Props {
  isOpen: boolean;
  /** The asset to edit; leave out to add a new one. */
  asset?: AssetView | null;
  onClose: () => void;
  onSaved?: (assetId: string) => void;
  /** For a new asset: copy its details from this one (Create asset from a PO line, Part F step 9). */
  copyFrom?: AssetView | null;
  /** Shown under the title, e.g. "From PO-2026-1002: Mitutoyo caliper". */
  subtitle?: string;
}

export function AssetFormModal({ isOpen, asset, onClose, onSaved, copyFrom, subtitle }: Props) {
  const db = useDb();
  const confirm = useConfirm();
  const editing = Boolean(asset);
  const taxonomy = db.taxonomy.filter((t) => t.active !== false);

  const initial = useMemo<Values>(() => {
    // A copy keeps what describes the item and where it lives; it's a new unit, so no serial or tag,
    // and it's due now until a calibration says otherwise.
    const src = asset ?? copyFrom;
    if (src) {
      const copy = !asset;
      return {
        id: copy ? nextSequentialId("CAL-", db.assets.map((a) => a.id)) : src.id,
        name: src.name,
        manufacturer: src.manufacturer,
        model: src.model,
        serial: copy ? "" : src.serial,
        typeId: src.typeId,
        subtypeId: src.subtypeId,
        departmentId: src.departmentId ?? "",
        ownerPersonId: src.ownerPersonId ?? "",
        locationId: src.locationId ?? "",
        rfidTag: copy ? "" : src.rfidTag ?? "",
        isStandard: src.isStandard,
        resolutionValue: src.resolution ? plainNumber(src.resolution.value) : "",
        resolutionUnit: src.resolution?.unit ?? "",
        calRequirement: src.calRequirement,
        limitedCalNote: src.limitedCalNote ?? "",
        calibrationProvider: src.calibrationProvider,
        assignedContractorId: src.assignedContractorId ?? "",
        estimatedCost: src.estimatedCostCents !== undefined ? (src.estimatedCostCents / 100).toFixed(2) : "",
        accreditationsRequired: src.accreditationsRequired,
        intervalMonths: src.intervalMonths,
        dueDateStyle: src.dueDateStyle ?? "",
        dueDate: copy ? todayLocal() : src.dueDate,
      };
    }
    const type = taxonomy[0];
    const sub = type?.subtypes.find((s) => s.active !== false);
    return {
      id: nextSequentialId("CAL-", db.assets.map((a) => a.id)),
      name: "",
      manufacturer: "",
      model: "",
      serial: "",
      typeId: type?.id ?? "",
      subtypeId: sub?.id ?? "",
      departmentId: "",
      ownerPersonId: "",
      locationId: "",
      rfidTag: "",
      isStandard: false,
      resolutionValue: "",
      resolutionUnit: "",
      calRequirement: "Calibration required",
      limitedCalNote: "",
      calibrationProvider: "Internal",
      assignedContractorId: "",
      estimatedCost: "",
      accreditationsRequired: [],
      // Interval is set per asset (it varies by gauge and use), not by subtype.
      intervalMonths: 12,
      dueDateStyle: "",
      // Not calibrated in this app yet, so it's due now unless you enter the date from its cert.
      dueDate: todayLocal(),
    };
    // Built once per open: App remounts the form with a new key each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [v, setV] = useState<Values>(initial);
  const [intervalReason, setIntervalReason] = useState("");
  // The owner picker shows only for a gauge one person is responsible for.
  const [onePerson, setOnePerson] = useState(Boolean(initial.ownerPersonId));
  // Files picked here are uploaded when the asset is saved.
  const [documents, setDocuments] = useState<{ id: string; file: File; kind: DocKind }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof Values>(key: K, value: Values[K]) => setV((prev) => ({ ...prev, [key]: value }));
  // The description fills itself in from make, model and subtype until it's typed over.
  const [nameAuto, setNameAuto] = useState(!asset && !copyFrom);
  const subName = (tid: string, sid: string) => db.taxonomy.find((t) => t.id === tid)?.subtypes.find((x) => x.id === sid)?.name ?? "";
  const setIdentity = (patch: Partial<Pick<Values, "manufacturer" | "model" | "typeId" | "subtypeId">>) =>
    setV((prev) => {
      const next = { ...prev, ...patch };
      if (nameAuto) next.name = suggestedDescription(db, next.manufacturer, next.model, subName(next.typeId, next.subtypeId));
      return next;
    });
  // Another asset of the same make and model: offer to copy how it's set up.
  const twin =
    !editing && v.model.trim()
      ? db.assets.find((a) => a.id !== v.id && a.manufacturer.trim().toLowerCase() === v.manufacturer.trim().toLowerCase() && normalize(a.model) === normalize(v.model))
      : undefined;
  const twinDiffers =
    twin &&
    (twin.typeId !== v.typeId ||
      twin.subtypeId !== v.subtypeId ||
      twin.intervalMonths !== v.intervalMonths ||
      twin.calibrationProvider !== v.calibrationProvider);
  const copyTwin = () => {
    if (!twin) return;
    setV((prev) => ({
      ...prev,
      typeId: twin.typeId,
      subtypeId: twin.subtypeId,
      name: nameAuto || !prev.name.trim() ? twin.name : prev.name,
      intervalMonths: twin.intervalMonths,
      calRequirement: twin.calRequirement,
      calibrationProvider: twin.calibrationProvider,
      assignedContractorId: twin.assignedContractorId ?? "",
      estimatedCost: twin.estimatedCostCents !== undefined ? (twin.estimatedCostCents / 100).toFixed(2) : "",
      accreditationsRequired: twin.accreditationsRequired,
      isStandard: twin.isStandard,
    }));
  };

  const selectedType = taxonomy.find((t) => t.id === v.typeId);
  const intervalChanged = editing && v.intervalMonths !== asset!.intervalMonths;
  const dirty = JSON.stringify(v) !== JSON.stringify(initial) || documents.length > 0;
  const existingDocs = asset ? db.attachments.filter((x) => x.active && x.owner.type === "Asset" && x.owner.id === asset.id) : [];

  // The due date the save will produce, worked out with the same rules as the data layer.
  const styleInUse = effectiveDueDateStyle(db, {
    dueDateStyle: v.dueDateStyle || undefined,
    typeId: v.typeId,
    subtypeId: v.subtypeId,
  });
  const defaultStyle = effectiveDueDateStyle(db, { dueDateStyle: undefined, typeId: v.typeId, subtypeId: v.subtypeId });
  const lastCal = asset?.lastCal ?? "";
  const previewDue = lastCal
    ? nextDueDate(lastCal, v.intervalMonths, styleInUse)
    : editing && (v.dueDateStyle || undefined) !== asset!.dueDateStyle
      ? roundDueDateEarlier(v.dueDate, styleInUse)
      : v.dueDate;

  const requestClose = async () => {
    if (
      dirty &&
      !(await confirm({
        title: editing ? "Discard your changes?" : "Discard this new asset?",
        message: "What you've entered will be lost.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        danger: true,
      }))
    ) {
      return;
    }
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const found = validateAsset(
      {
        id: v.id,
        name: v.name,
        model: v.model,
        intervalMonths: v.intervalMonths,
        resolutionValue: v.resolutionValue,
        resolutionUnit: v.resolutionUnit,
      },
      db.assets.map((a) => a.id),
      asset?.id
    );
    if (intervalChanged && !intervalReason.trim()) found.intervalReason = "Give a reason for the interval change.";
    if (v.calibrationProvider === "External" && !v.assignedContractorId) found.contractor = "Pick the contractor.";
    if (v.calRequirement === "Limited calibration" && !v.limitedCalNote.trim()) {
      found.limitedCalNote = "Say what's limited.";
    }
    if (!lastCal && !v.dueDate) found.dueDate = "Enter the due date.";
    if (!v.typeId) found.type = "Pick a type.";
    if (!v.subtypeId) found.subtype = "Pick or add a sub-discipline.";
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    const fields = {
      name: v.name.trim(),
      manufacturer: v.manufacturer.trim() || "Generic",
      model: v.model.trim(),
      serial: v.serial.trim() || "N/A",
      typeId: v.typeId,
      subtypeId: v.subtypeId,
      departmentId: v.departmentId || undefined,
      ownerPersonId: v.ownerPersonId || undefined,
      locationId: v.locationId || undefined,
      rfidTag: v.rfidTag.trim() || undefined,
      isStandard: v.isStandard,
      resolution: v.resolutionValue.trim()
        ? { value: Number(v.resolutionValue), unit: v.resolutionUnit.trim() }
        : undefined,
      calRequirement: v.calRequirement,
      limitedCalNote: v.calRequirement === "Limited calibration" ? v.limitedCalNote.trim() : undefined,
      calibrationProvider: v.calibrationProvider,
      assignedContractorId: v.calibrationProvider === "External" ? v.assignedContractorId : undefined,
      estimatedCostCents:
        v.estimatedCost.trim()
          ? Math.round(Number(v.estimatedCost) * 100)
          : undefined,
      accreditationsRequired: v.accreditationsRequired,
      intervalMonths: v.intervalMonths,
      dueDateStyle: v.dueDateStyle || undefined,
    };

    setSaving(true);
    try {
      if (asset) {
        await withToast(
          (async () => {
            await api.updateAsset(
              asset.id,
              lastCal ? fields : { ...fields, dueDate: v.dueDate },
              asset.version,
              { intervalReason }
            );
            for (const d of documents) {
              await api.addAttachment({ type: "Asset", id: asset.id }, d.file, d.kind);
            }
          })(),
          `${asset.id} saved`
        );
        onSaved?.(asset.id);
      } else {
        const created = await withToast(
          api.createAsset(
            {
              ...fields,
              id: v.id.trim(),
              lifecycle: "Active",
              custody: "In house",
              lastCal: "",
              dueDate: v.dueDate,
            },
            []
          ).then(async (a) => {
            for (const d of documents) await api.addAttachment({ type: "Asset", id: a.id }, d.file, d.kind);
            return a;
          }),
          `Asset ${v.id.trim()} added`
        );
        onSaved?.(created.id);
      }
      onClose();
    } catch {
      // Toast shows the error; the form stays open with everything entered.
    } finally {
      setSaving(false);
    }
  };

  const contractors = db.contractors.filter((c) => c.active);
  const people = db.people.filter((p) => p.active || p.id === v.ownerPersonId);
  const departments = db.departments.filter((d) => d.active || d.id === v.departmentId);

  return (
    <Modal open={isOpen} onRequestClose={requestClose} size="md" labelledBy="asset-form-title">
      <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between">
        <div>
          <span className="text-[0.75rem] font-mono uppercase text-indigo-400">
            {editing ? `Edit · version ${asset!.version}` : "Equipment registry"}
          </span>
          <h2 id="asset-form-title" className="text-base font-semibold text-zinc-100">
            {editing ? `${asset!.id} ${asset!.name}` : "Add Asset"}
            {subtitle && <span className="block text-xs font-normal text-zinc-400 mt-0.5">{subtitle}</span>}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void requestClose()}
          className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
        {/* Identity */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Field label="Asset ID" required error={errors.id} hint={editing ? "Asset IDs never change." : undefined}>
            <TextInput
              value={v.id}
              disabled={editing}
              invalid={Boolean(errors.id)}
              onChange={(e) => set("id", e.target.value)}
              className="font-mono"
            />
          </Field>
          <Field label="Description" required error={errors.name} className="md:col-span-3">
            <TextInput
              value={v.name}
              invalid={Boolean(errors.name)}
              placeholder="Fills in from the make, model and sub-discipline"
              onChange={(e) => {
                set("name", e.target.value);
                setNameAuto(!e.target.value.trim());
              }}
            />
          </Field>
          <MakeModelFields
            make={v.manufacturer}
            model={v.model}
            onMake={(x) => setIdentity({ manufacturer: x })}
            onModel={(x) => setIdentity({ model: x })}
            modelRequired
            modelError={errors.model}
          />
          <Field label="Serial">
            <TextInput value={v.serial} onChange={(e) => set("serial", e.target.value)} className="font-mono" />
          </Field>
          <Field label="RFID / barcode tag" hint="Scanning it opens this asset (later).">
            <TextInput value={v.rfidTag} onChange={(e) => set("rfidTag", e.target.value)} className="font-mono" />
          </Field>
        </div>

        {twin && twinDiffers && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-sky-500/10 border border-sky-500/30 text-sky-200">
            <span className="flex-1">
              {twin.id} is the same make and model. Use its type, interval and calibration setup?
            </span>
            <button type="button" onClick={copyTwin} className="px-2.5 py-1 rounded-md bg-sky-500/20 hover:bg-sky-500/30 text-sky-100 font-medium cursor-pointer">
              Use {twin.id}'s setup
            </button>
          </div>
        )}

        {/* Type */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-zinc-800/80">
          <Field label="Discipline" hint="Pick one, or add a new type at the end of the list.">
            <ListPicker
              value={v.typeId}
              options={(db.taxonomy.filter((t) => t.active !== false || t.id === v.typeId)).map((t) => ({ id: t.id, label: t.name }))}
              onChange={(id) => {
                const type = getState().taxonomy.find((t) => t.id === id);
                const sub = type?.subtypes.find((s) => s.active !== false);
                setIdentity({ typeId: id, subtypeId: sub?.id ?? "" });
              }}
              newLabel="type"
              newPlaceholder="e.g. Torque"
              onCreate={(name) => api.ensureEquipmentType(name)}
            />
          </Field>
          <Field label="Sub-discipline" error={errors.subtype} hint={`Subtypes of ${selectedType?.name ?? "the type"}. Used to find the calibration sheet.`}>
            <ListPicker
              value={v.subtypeId}
              emptyLabel={selectedType?.subtypes.some((s) => s.active !== false) ? undefined : "None yet"}
              options={(selectedType?.subtypes ?? []).filter((s) => s.active !== false || s.id === v.subtypeId).map((s) => ({ id: s.id, label: s.name }))}
              onChange={(id) => setIdentity({ subtypeId: id })}
              newLabel={`subtype of ${selectedType?.name ?? "this type"}`}
              newPlaceholder="e.g. Click Torque Wrench"
              onCreate={(name) => api.ensureSubtype(v.typeId, name)}
              disabled={!v.typeId}
            />
          </Field>
        </div>

        {/* Ownership */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-zinc-800/80">
          <Field label="Department">
            <ListPicker
              value={v.departmentId}
              emptyLabel="None"
              options={departments.map((d) => ({ id: d.id, label: d.name }))}
              onChange={(id) => set("departmentId", id)}
              newLabel="department"
              onCreate={(name) => api.ensureDepartment(name)}
            />
          </Field>
          <div className="space-y-2">
            <Toggle
              checked={onePerson}
              onChange={(on) => {
                setOnePerson(on);
                if (!on) set("ownerPersonId", "");
              }}
              label="If controlled by one person"
              hint="Off: the gauge belongs to its department."
            />
            {onePerson && (
              <Field label="Controlled by">
                <ListPicker
                  value={v.ownerPersonId}
                  emptyLabel="Pick a person"
                  options={people.map((p) => ({ id: p.id, label: p.name }))}
                  onChange={(id) => set("ownerPersonId", id)}
                  newLabel="person"
                  onCreate={(name) => api.ensurePerson(name, v.departmentId || undefined)}
                />
              </Field>
            )}
          </div>
          <Field label="Location">
            <LocationPicker value={v.locationId} onChange={(id) => set("locationId", id)} />
          </Field>
        </div>

        {/* Calibration needs */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-zinc-800/80">
          <Field label="Calibration requirement" error={errors.limitedCalNote}>
            <Select value={v.calRequirement} onChange={(e) => set("calRequirement", e.target.value as CalRequirement)}>
              {CAL_REQUIREMENTS.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </Select>
            {v.calRequirement === "Limited calibration" && (
              <TextInput
                value={v.limitedCalNote}
                placeholder="What's limited, e.g. 0–1 in only"
                invalid={Boolean(errors.limitedCalNote)}
                onChange={(e) => set("limitedCalNote", e.target.value)}
                className="mt-1.5"
              />
            )}
          </Field>
          <div className="pt-6">
            <Toggle
              checked={v.isStandard}
              onChange={(c) => set("isStandard", c)}
              label="Reference standard"
              hint="Can be picked in runs and carries an uncertainty table."
            />
          </div>
        </div>

        {/* Who calibrates */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-zinc-800/80">
          <Field label="Calibrated by">
            <Select
              value={v.calibrationProvider}
              onChange={(e) => set("calibrationProvider", e.target.value as Values["calibrationProvider"])}
            >
              <option value="Internal">In house</option>
              <option value="External">Contractor</option>
            </Select>
          </Field>
          {v.calibrationProvider === "External" && (
            <>
              <Field label="Contractor" required error={errors.contractor}>
                <ListPicker
                  value={v.assignedContractorId}
                  invalid={Boolean(errors.contractor)}
                  options={contractors.map((c) => ({ id: c.id, label: c.name }))}
                  onChange={(id) => set("assignedContractorId", id)}
                  newLabel="contractor"
                  extraFields={[]}
                  onCreate={async (name) =>
                    (
                      await api.saveContractor(
                        {
                          id: newId("ORG-CONT"),
                          name,
                          vendorKind: "Cal contractor",
                          accountCode: "",
                          paymentTerms: getState().settings.defaultPaymentTerms,
                          accreditationsHeld: [],
                          locations: [],
                          contacts: [],
                        },
                        true
                      )
                    ).id
                  }
                />
              </Field>
            </>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Field
            label={`Outside calibration price (${db.settings.currencySymbol})`}
            hint={v.calibrationProvider === "External" ? "What the vendor charges; used as the price when you raise a PO to send it out." : "What an outside lab would charge. Used for the in-house savings report."}
          >
            <TextInput inputMode="decimal" aria-label="Outside calibration price" value={v.estimatedCost} placeholder="0.00" onChange={(e) => set("estimatedCost", e.target.value)} className="font-mono" />
          </Field>
        </div>

        {db.accreditations.some((a) => a.active) && (
          <div className="space-y-1.5">
            <span className="block text-zinc-400">Accreditation required for its calibration</span>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {db.accreditations
                .filter((a) => a.active)
                .map((a) => (
                  <label key={a.id} className="flex items-center gap-2 text-zinc-200 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      className="accent-indigo-500"
                      checked={v.accreditationsRequired.includes(a.id)}
                      onChange={(e) =>
                        set(
                          "accreditationsRequired",
                          e.target.checked
                            ? [...v.accreditationsRequired, a.id]
                            : v.accreditationsRequired.filter((x) => x !== a.id)
                        )
                      }
                    />
                    {a.name}
                  </label>
                ))}
            </div>
          </div>
        )}

        {/* Interval and due date */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-zinc-800/80">
          <Field label="Interval (months)" error={errors.intervalMonths}>
            <TextInput
              inputMode="numeric"
              value={String(v.intervalMonths)}
              invalid={Boolean(errors.intervalMonths)}
              onChange={(e) => set("intervalMonths", Number.parseInt(e.target.value || "0", 10) || 0)}
              className="font-mono"
            />
          </Field>
          <Field label="Due-date style" hint={`Default: ${defaultStyle}`}>
            <Select
              value={v.dueDateStyle}
              onChange={(e) => set("dueDateStyle", e.target.value as Values["dueDateStyle"])}
            >
              <option value="">Default ({defaultStyle})</option>
              {STYLES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
          </Field>
          {lastCal ? (
            <Field label="Next due" hint={`Last calibrated ${lastCal} · worked out from the interval and style`}>
              <div className="h-9 px-3 rounded-lg bg-zinc-950/60 border border-zinc-800 font-mono text-zinc-200 flex items-center">
                {previewDue}
              </div>
            </Field>
          ) : (
            <Field
              label="Current due date"
              error={errors.dueDate}
              hint={
                editing && previewDue !== v.dueDate
                  ? `Moves to ${previewDue} with the new style`
                  : "From its current cert, or today if unknown."
              }
            >
              <TextInput
                type="date"
                value={v.dueDate}
                invalid={Boolean(errors.dueDate)}
                onChange={(e) => set("dueDate", e.target.value)}
                className="font-mono"
              />
            </Field>
          )}
          {intervalChanged && (
            <Field
              label={`Why change the interval from ${asset!.intervalMonths} to ${v.intervalMonths} months?`}
              required
              error={errors.intervalReason}
              hint="Saved in the interval history with your name, for audits."
              className="md:col-span-3"
            >
              <TextArea
                rows={2}
                value={intervalReason}
                invalid={Boolean(errors.intervalReason)}
                placeholder="e.g., 4 clean as-found results in a row"
                onChange={(e) => setIntervalReason(e.target.value)}
              />
            </Field>
          )}
        </div>

        {/* Documents: manuals, datasheets, old certs. Uploaded when the asset is saved. */}
        <div className="space-y-2 pt-4 border-t border-zinc-800/80">
          <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-indigo-400" />
            Documents ({existingDocs.length + documents.length})
          </span>
          {existingDocs.map((d) => (
            <div key={d.id} className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800">
              <AttachmentLink attachment={d} />
              <span className="ml-auto text-[0.75rem] text-zinc-400">{d.kind}</span>
              <button
                type="button"
                title="Remove (kept in history)"
                onClick={() => withToast(api.removeAttachment(d.id), `${d.fileName} removed`).catch(() => {})}
                className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                aria-label={`Remove ${d.fileName}`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          {documents.map((d) => (
            <PendingFileRow
              key={d.id}
              file={d.file}
              onRemove={() => setDocuments((prev) => prev.filter((x) => x.id !== d.id))}
              extra={
                <select
                  value={d.kind}
                  aria-label="Document type"
                  onChange={(e) => setDocuments((prev) => prev.map((x) => (x.id === d.id ? { ...x, kind: e.target.value as DocKind } : x)))}
                  className="h-6 px-1.5 rounded bg-zinc-900 border border-zinc-800 text-[0.75rem] text-indigo-300"
                >
                  {DOC_KINDS.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              }
            />
          ))}
          <FilePicker
            multiple
            label="Add documents"
            hint="Manuals, datasheets, old certificates… or drop files here"
            onFiles={(files) =>
              setDocuments((prev) => [...prev, ...files.map((file) => ({ id: newId("DOC"), file, kind: guessDocKind(file.name) }))])
            }
          />
        </div>

        <div className="pt-4 border-t border-zinc-800/80 flex items-center justify-end gap-2.5">
          {Object.keys(errors).length > 0 && (
            <span className="mr-auto text-[0.75rem] text-rose-400">Check the highlighted fields.</span>
          )}
          <button
            type="button"
            onClick={() => void requestClose()}
            className="px-4 py-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? "Saving…" : editing ? "Save Changes" : "Add Asset"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const DOC_KINDS = ["Manual", "Datasheet", "Certificate", "SOP", "Photo", "Other"] as const;
type DocKind = (typeof DOC_KINDS)[number];

/** A first guess from the file name; it can be changed before saving. */
function guessDocKind(name: string): DocKind {
  const n = name.toLowerCase();
  if (/cert|calib/.test(n)) return "Certificate";
  if (/manual|guide|user/.test(n)) return "Manual";
  if (/datasheet|spec/.test(n)) return "Datasheet";
  if (/sop|proc/.test(n)) return "SOP";
  if (/\.(jpe?g|png|heic|webp)$/.test(n)) return "Photo";
  return "Other";
}
