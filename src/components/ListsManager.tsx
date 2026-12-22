import { useState } from "react";
import { Archive, Check, Pencil, Plus, RotateCcw } from "lucide-react";
import { Toggle } from "./ui/Field";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { withToast } from "../utils/notify";

type ListKind = "departments" | "people" | "accreditations";

interface Row {
  id: string;
  name: string;
  active: boolean;
  [k: string]: unknown;
}

interface ExtraField {
  key: string;
  label: string;
  /** Options for a picker; a plain text box when absent. */
  options?: { value: string; label: string }[];
  placeholder?: string;
}

const inputCls = "h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500";

/**
 * Settings › one managed list (I3): add, rename, edit its extra fields, make inactive or active
 * again. Inactive entries are hidden from pickers; anything already using one keeps it. Every
 * change saves straight away and is logged.
 */
export function ListManager({ kind }: { kind: ListKind }) {
  const db = useDb();
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<string | null>(null); // id, or "new"
  const [form, setForm] = useState<Record<string, string>>({});

  const people = db.people.filter((p) => p.active).map((p) => ({ value: p.id, label: p.name }));
  const departments = db.departments.filter((d) => d.active).map((d) => ({ value: d.id, label: d.name }));
  const nameOf = (list: { id: string; name: string }[], id: unknown) => (id ? list.find((x) => x.id === id)?.name ?? String(id) : "—");

  const spec: {
    title: string;
    noun: string;
    rows: Row[];
    extra: ExtraField[];
    show: (r: Row) => string[];
    used: (r: Row) => string;
    save: (id: string | null, f: Record<string, string>) => Promise<unknown>;
    setActive: (id: string, active: boolean) => Promise<unknown>;
    blurb: string;
  } = {
    departments: {
      title: "Departments",
      noun: "department",
      rows: db.departments as unknown as Row[],
      extra: [
        { key: "headPersonId", label: "Head", options: people },
        { key: "email", label: "Due-notice email", placeholder: "blank = the head's email" },
      ],
      show: (r: Row) => [nameOf(db.people, r.headPersonId), String(r.email ?? "") || "—"],
      used: (r: Row) => {
        const n = db.assets.filter((a) => a.departmentId === r.id && a.lifecycle === "Active").length;
        const p = db.people.filter((x) => x.departmentId === r.id && x.active).length;
        return [n && `${n} asset${n === 1 ? "" : "s"}`, p && `${p} ${p === 1 ? "person" : "people"}`].filter(Boolean).join(", ") || "Not used";
      },
      save: (id: string | null, f: Record<string, string>) => api.saveDepartment(id, { name: f.name, headPersonId: f.headPersonId, email: f.email }),
      setActive: api.setDepartmentActive,
      blurb: "Groups that own equipment. Used on assets, people, reports and the due-gauge emails.",
    },
    people: {
      title: "People",
      noun: "person",
      rows: db.people as unknown as Row[],
      extra: [
        { key: "departmentId", label: "Department", options: departments },
        { key: "email", label: "Email", placeholder: "name@company.com" },
      ],
      show: (r: Row) => [nameOf(db.departments, r.departmentId), String(r.email ?? "") || "—"],
      used: (r: Row) => {
        const n = db.assets.filter((a) => a.ownerPersonId === r.id && a.lifecycle === "Active").length;
        return n ? `Owns ${n} asset${n === 1 ? "" : "s"}` : "Not used";
      },
      save: (id: string | null, f: Record<string, string>) => api.savePerson(id, { name: f.name, departmentId: f.departmentId, email: f.email }),
      setActive: api.setPersonActive,
      blurb: "People who own or are responsible for equipment. They don't need to use the app.",
    },
    accreditations: {
      title: "Accreditations",
      noun: "accreditation",
      rows: db.accreditations as unknown as Row[],
      extra: [],
      show: () => [],
      used: (r: Row) => {
        const c = db.contractors.filter((x) => x.active && x.accreditationsHeld.some((h) => h.accreditationId === r.id)).length;
        const a = db.assets.filter((x) => x.lifecycle === "Active" && x.accreditationsRequired.includes(r.id)).length;
        return [c && `${c} contractor${c === 1 ? "" : "s"}`, a && `required by ${a} asset${a === 1 ? "" : "s"}`].filter(Boolean).join(", ") || "Not used";
      },
      save: (id: string | null, f: Record<string, string>) => api.saveAccreditation(id, { name: f.name }),
      setActive: api.setAccreditationActive,
      blurb: "Accreditation levels a contractor holds and an asset can require: the standard (ISO/IEC 17025, NADCAP, ISO 9001…), not the body that grants it (A2LA, ANAB).",
    },
  }[kind];

  // Name, one column per extra field, "Used by", buttons.
  const cols = { gridTemplateColumns: `minmax(10rem,1.2fr) ${"minmax(8rem,1fr) ".repeat(spec.extra.length)}minmax(10rem,1fr) 4rem` };
  const rows = spec.rows.filter((r) => showInactive || r.active).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  const inactiveCount = spec.rows.filter((r) => !r.active).length;

  const startEdit = (r: Row | null) => {
    setEditing(r ? r.id : "new");
    const f: Record<string, string> = { name: r?.name ?? "" };
    for (const x of spec.extra) f[x.key] = r ? String(r[x.key] ?? "") : "";
    setForm(f);
  };
  const submit = () =>
    withToast(spec.save(editing === "new" ? null : editing, form), editing === "new" ? `${form.name.trim()} added` : "Saved")
      .then(() => setEditing(null))
      .catch(() => {});

  const editRow = (
    <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 bg-zinc-950/40">
      <input
        autoFocus
        aria-label="Name"
        value={form.name ?? ""}
        placeholder={`${spec.noun[0].toUpperCase()}${spec.noun.slice(1)} name`}
        onChange={(e) => setForm({ ...form, name: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") {
            e.stopPropagation();
            setEditing(null);
          }
        }}
        className={`${inputCls} w-56`}
      />
      {spec.extra.map((x) =>
        x.options ? (
          <select key={x.key} aria-label={x.label} value={form[x.key] ?? ""} onChange={(e) => setForm({ ...form, [x.key]: e.target.value })} className={`${inputCls} w-48`}>
            <option value="">{x.label}: none</option>
            {x.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <input key={x.key} aria-label={x.label} value={form[x.key] ?? ""} placeholder={x.placeholder ?? x.label} onChange={(e) => setForm({ ...form, [x.key]: e.target.value })} className={`${inputCls} w-56`} />
        )
      )}
      <button type="button" onClick={submit} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer">
        <Check className="w-3.5 h-3.5" /> {editing === "new" ? "Add" : "Save"}
      </button>
      <button type="button" onClick={() => setEditing(null)} className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
        Cancel
      </button>
    </div>
  );

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <h4 className="text-sm font-semibold text-zinc-200">{spec.title}</h4>
        <span className="text-zinc-500">{spec.blurb}</span>
        <span className="flex-1" />
        {inactiveCount > 0 && <Toggle checked={showInactive} onChange={setShowInactive} label={`Show inactive (${inactiveCount})`} />}
        <button
          type="button"
          onClick={() => startEdit(null)}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" /> Add {spec.noun}
        </button>
      </div>
      <div className="rounded-xl border border-zinc-800 divide-y divide-zinc-800/70 overflow-hidden">
        {editing === "new" && editRow}
        {rows.length > 0 && (
          <div className="px-4 py-1.5 grid gap-3 text-zinc-500 bg-zinc-900/60" style={cols}>
            <span>Name</span>
            {spec.extra.map((x) => (
              <span key={x.key}>{x.label}</span>
            ))}
            <span>Used by</span>
            <span />
          </div>
        )}
        {rows.map((r) =>
          editing === r.id ? (
            <div key={r.id}>{editRow}</div>
          ) : (
            <div
              key={r.id}
              className={`px-4 py-2 grid gap-3 items-center ${r.active ? "" : "opacity-50"}`}
              style={cols}
            >
              <span className="text-zinc-100 truncate">
                {r.name}
                {!r.active && <span className="ml-2 text-zinc-500">(inactive)</span>}
              </span>
              {spec.show(r).map((v, i) => (
                <span key={i} className="text-zinc-400 truncate">
                  {v}
                </span>
              ))}
              <span className="text-zinc-500 truncate">{spec.used(r)}</span>
              <span className="flex items-center justify-end gap-0.5">
                {r.active && (
                  <button type="button" aria-label={`Edit ${r.name}`} title="Edit" onClick={() => startEdit(r)} className="p-1.5 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`${r.active ? "Make inactive" : "Make active"}: ${r.name}`}
                  title={r.active ? "Make inactive (hidden from pickers; kept where used)" : "Make active again"}
                  onClick={() => withToast(spec.setActive(r.id, !r.active), `${r.name} ${r.active ? "made inactive" : "is active again"}`).catch(() => {})}
                  className="p-1.5 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  {r.active ? <Archive className="w-3.5 h-3.5" /> : <RotateCcw className="w-3.5 h-3.5" />}
                </button>
              </span>
            </div>
          )
        )}
        {rows.length === 0 && editing !== "new" && <p className="px-4 py-4 text-zinc-500">None yet.</p>}
      </div>
    </div>
  );
}

