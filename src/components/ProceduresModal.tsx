import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { Archive, BookOpen, Check, Pencil, Plus, RotateCcw, Search, X } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, TextInput, Toggle } from "./ui/Field";
import { AttachmentLink, FilePicker, PendingFileRow } from "./ui/FilePicker";
import { Procedure } from "../types/metrology";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { withToast } from "../utils/notify";

/**
 * The Procedures list (I4): every written procedure with its SOP file.
 * With `onSelect` it's a picker (click a row to use it on a sheet); without, it's for managing.
 * Either way you can add a procedure, edit one, upload its SOP, or retire it.
 */
export function ProceduresModal({
  selectedId,
  onSelect,
  onClose,
}: {
  selectedId?: string;
  onSelect?: (procedureId: string) => void;
  onClose: () => void;
}) {
  const db = useDb();
  const [q, setQ] = useState("");
  const [showRetired, setShowRetired] = useState(false);
  const [editing, setEditing] = useState<Procedure | "new" | null>(null);

  const usedBy = (id: string) => db.templates.filter((t) => t.active && t.procedureId === id).length;
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return db.procedures
      .filter((p) => showRetired || p.active || p.id === selectedId)
      .filter((p) => !t || `${p.number} ${p.title} ${p.note ?? ""}`.toLowerCase().includes(t))
      .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  }, [db.procedures, q, showRetired, selectedId]);

  return (
    <Modal open onRequestClose={onClose} size="lg" labelledBy="proc-title">
      <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between gap-3">
        <h2 id="proc-title" className="text-base font-semibold text-zinc-100 flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-indigo-400" /> {onSelect ? "Choose a procedure" : "Procedures"}
        </h2>
        <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label="Close">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[14rem]">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              autoFocus
              value={q}
              placeholder="Search number or title…"
              onChange={(e) => setQ(e.target.value)}
              className="w-full h-9 pl-8 pr-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
            />
          </div>
          <Toggle checked={showRetired} onChange={setShowRetired} label="Show retired" />
          <button
            type="button"
            onClick={() => setEditing("new")}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> New procedure
          </button>
        </div>

        {editing === "new" && (
          <ProcedureForm
            onCancel={() => setEditing(null)}
            onSaved={(p) => {
              setEditing(null);
              if (onSelect) onSelect(p.id);
            }}
            selecting={Boolean(onSelect)}
          />
        )}

        <div className="rounded-xl border border-zinc-800 divide-y divide-zinc-800/70">
          {list.map((p) =>
            editing !== "new" && editing?.id === p.id ? (
              <div key={p.id} className="p-3">
                <ProcedureForm procedure={p} onCancel={() => setEditing(null)} onSaved={() => setEditing(null)} />
              </div>
            ) : (
              <div
                key={p.id}
                className={`px-4 py-2.5 flex items-center gap-3 ${p.id === selectedId ? "bg-indigo-500/10" : ""} ${p.active ? "" : "opacity-60"}`}
              >
                <button
                  type="button"
                  disabled={!onSelect || !p.active}
                  onClick={() => onSelect?.(p.id)}
                  className={`flex-1 min-w-0 text-left space-y-0.5 ${onSelect && p.active ? "cursor-pointer" : "cursor-default"}`}
                >
                  <span className="flex items-center gap-2">
                    {p.id === selectedId && <Check className="w-3.5 h-3.5 text-indigo-400" />}
                    <span className="font-mono text-indigo-300">{p.number}</span>
                    <span className="text-zinc-500">Rev {p.revision || "—"}</span>
                    {!p.active && <span className="px-1.5 rounded bg-zinc-800 text-zinc-400">Retired</span>}
                  </span>
                  <span className="block text-zinc-100 truncate">{p.title}</span>
                  <span className="flex items-center gap-3 text-zinc-500">
                    <span>
                      {usedBy(p.id)} sheet{usedBy(p.id) === 1 ? "" : "s"}
                    </span>
                    {p.sopAttachmentId ? (
                      <AttachmentLink attachment={db.attachments.find((a) => a.id === p.sopAttachmentId)} />
                    ) : (
                      <span className="text-amber-400/80">No SOP file</span>
                    )}
                  </span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  {onSelect && p.active && (
                    <button type="button" onClick={() => onSelect(p.id)} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 cursor-pointer">
                      {p.id === selectedId ? "Selected" : "Use"}
                    </button>
                  )}
                  <button type="button" title="Edit" onClick={() => setEditing(p)} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label={`Edit ${p.number}`}>
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  {p.active ? (
                    <button
                      type="button"
                      title="Retire"
                      onClick={() => withToast(api.setProcedureActive(p.id, false), `${p.number} retired`).catch(() => {})}
                      className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                      aria-label={`Retire ${p.number}`}
                    >
                      <Archive className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      title="Restore"
                      onClick={() => withToast(api.setProcedureActive(p.id, true), `${p.number} restored`).catch(() => {})}
                      className="p-1.5 rounded-lg text-emerald-300 hover:bg-zinc-800 cursor-pointer"
                      aria-label={`Restore ${p.number}`}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )
          )}
          {list.length === 0 && (
            <div className="px-4 py-6 text-center text-zinc-500">{db.procedures.length ? "No procedures match." : "No procedures yet. Add the first one."}</div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Add or edit one procedure, with its SOP file. */
function ProcedureForm({
  procedure,
  onCancel,
  onSaved,
  selecting,
}: {
  procedure?: Procedure;
  onCancel: () => void;
  onSaved: (p: Procedure) => void;
  selecting?: boolean;
}) {
  const db = useDb();
  const [number, setNumber] = useState(procedure?.number ?? "");
  const [title, setTitle] = useState(procedure?.title ?? "");
  const [revision, setRevision] = useState(procedure?.revision ?? "");
  const [note, setNote] = useState(procedure?.note ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [saving, whileBusy] = useBusy();
  const sop = db.attachments.find((a) => a.id === procedure?.sopAttachmentId);

  const save = () =>
    whileBusy(async () => {
      if (saving || !number.trim() || !title.trim()) return;
      const p = await withToast(api.saveProcedure(procedure?.id ?? null, { number, title, revision, note }, file ?? undefined), procedure ? "Procedure saved" : "Procedure added");
      onSaved(p);
    });

  return (
    <div className="p-4 rounded-xl border border-indigo-500/40 bg-indigo-500/5 space-y-3">
      <div className="grid grid-cols-1 md:grid-cols-[12rem_minmax(0,1fr)_6rem] gap-3">
        <Field label="Document number" required>
          <TextInput autoFocus value={number} placeholder="PROC-ELEC-009" onChange={(e) => setNumber(e.target.value)} className="font-mono" />
        </Field>
        <Field label="Title" required>
          <TextInput value={title} placeholder="e.g., Handheld DMM verification" onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Revision">
          <TextInput value={revision} placeholder="A" onChange={(e) => setRevision(e.target.value)} className="font-mono" />
        </Field>
      </div>
      <Field label="Note">
        <TextInput value={note} placeholder="Optional" onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="space-y-1.5">
        <span className="block text-zinc-400">SOP file</span>
        {sop && !file && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800">
            <AttachmentLink attachment={sop} />
            <span className="ml-auto text-zinc-500">current</span>
          </div>
        )}
        {file ? (
          <PendingFileRow file={file} onRemove={() => setFile(null)} />
        ) : (
          <FilePicker accept=".pdf,.doc,.docx,image/*" label={sop ? "Replace SOP" : "Upload SOP"} hint="PDF or Word; opens from the sheet during a run" onFiles={(f) => setFile(f[0])} />
        )}
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="px-3.5 py-2 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
          Cancel
        </button>
        <button
          type="button"
          disabled={saving || !number.trim() || !title.trim()}
          onClick={() => void save()}
          className="px-3.5 py-2 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
        >
          {procedure ? "Save" : selecting ? "Add and use" : "Add procedure"}
        </button>
      </div>
    </div>
  );
}
