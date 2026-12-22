import { useState } from "react";
import { Check, X } from "lucide-react";

/**
 * A dropdown that ends with "+ New …" (H1 step 1). Choosing it opens a small inline form;
 * saving creates the item with its own data and drops it straight into this field.
 *
 *   <ListPicker
 *     value={departmentId}
 *     options={departments.map(d => ({ id: d.id, label: d.name }))}
 *     onChange={setDepartmentId}
 *     newLabel="department"
 *     onCreate={async (name) => api.ensureDepartment(name)}
 *   />
 */

export interface PickerOption {
  id: string;
  label: string;
  /** Greyed out with this reason. */
  disabledReason?: string;
}

interface Props {
  value: string;
  options: PickerOption[];
  onChange: (id: string) => void;
  /** Text for the empty choice, e.g. "None". Omit to make a choice required. */
  emptyLabel?: string;
  /** e.g. "department" → "+ New department…". */
  newLabel: string;
  /** Placeholder for the new item's name. */
  newPlaceholder?: string;
  /** Extra fields for the new item, shown under the name (e.g. billing terms for a contractor). */
  extraFields?: { key: string; placeholder: string }[];
  /** Creates the item and returns its ID. Reject with an Error to show a message. */
  onCreate: (name: string, extra: Record<string, string>) => Promise<string | undefined>;
  disabled?: boolean;
  invalid?: boolean;
}

const NEW = "__new__";

export function ListPicker({
  value,
  options,
  onChange,
  emptyLabel,
  newLabel,
  newPlaceholder,
  extraFields = [],
  onCreate,
  disabled,
  invalid,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [extra, setExtra] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancel = () => {
    setCreating(false);
    setName("");
    setExtra({});
    setError(null);
  };

  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const id = await onCreate(name.trim(), extra);
      if (id) onChange(id);
      cancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const fieldClass =
    "w-full h-9 rounded-lg bg-zinc-950 border text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500";

  if (creating) {
    return (
      <div className="space-y-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/5 p-2">
        <div className="flex gap-1.5">
          <input
            autoFocus
            value={name}
            placeholder={newPlaceholder ?? `New ${newLabel} name`}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              // Enter saves this small form, not the whole popup; Escape just cancels it.
              if (e.key === "Enter") {
                e.preventDefault();
                void save();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }}
            className={`${fieldClass} px-2.5 border-zinc-800`}
          />
          <button
            type="button"
            title="Add"
            disabled={!name.trim() || busy}
            onClick={() => void save()}
            className="shrink-0 h-9 w-9 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center cursor-pointer"
          >
            <Check className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Cancel"
            onClick={cancel}
            className="shrink-0 h-9 w-9 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {extraFields.map((f) => (
          <input
            key={f.key}
            value={extra[f.key] ?? ""}
            placeholder={f.placeholder}
            onChange={(e) => setExtra((prev) => ({ ...prev, [f.key]: e.target.value }))}
            className={`${fieldClass} h-8 px-2.5 border-zinc-800`}
          />
        ))}
        {error && <p className="text-[0.75rem] text-rose-400">{error}</p>}
      </div>
    );
  }

  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value === NEW) setCreating(true);
        else onChange(e.target.value);
      }}
      className={`${fieldClass} px-2.5 disabled:opacity-50 ${invalid ? "border-rose-500/70" : "border-zinc-800"}`}
    >
      {emptyLabel !== undefined ? <option value="">{emptyLabel}</option> : !value && <option value="">Choose…</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id} disabled={Boolean(o.disabledReason)}>
          {o.label}
          {o.disabledReason ? ` — ${o.disabledReason}` : ""}
        </option>
      ))}
      <option value={NEW}>+ New {newLabel}…</option>
    </select>
  );
}

