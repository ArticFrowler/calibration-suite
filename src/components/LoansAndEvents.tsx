import { btn, primary, quiet } from "./ui/buttons";
import { useBusy } from "../hooks/useBusy";
import { useMemo, useState } from "react";
import { ArrowDownToLine, ArrowUpFromLine, Plus, Trash2, Wrench } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextArea, TextInput, Toggle } from "./ui/Field";
import { ReasonModal } from "./AssignAssetsModals";
import * as api from "../data/api";
import { useDb, useFormatDate } from "../data/hooks";
import { can } from "../data/permissions";
import { todayLocal } from "../utils/dates";
import { addDays } from "../utils/planning";
import { formatMoney, parseMoney } from "../utils/purchasing";
import { withToast } from "../utils/notify";
import type { AssetEventKind, AssetView } from "../types/metrology";


/** Lend a gauge to someone, with a date it should be back. */
export function CheckOutModal({ asset, onClose }: { asset: AssetView; onClose: () => void }) {
  const db = useDb();
  const fd = useFormatDate();
  const today = todayLocal();
  const [personId, setPersonId] = useState(asset.ownerPersonId ?? "");
  const [back, setBack] = useState(addDays(today, db.settings.loanDays));
  const [note, setNote] = useState("");
  const [busy, whileBusy] = useBusy();
  const people = db.people.filter((p) => p.active);
  // A loan that runs past the due date means the gauge is out when it should be calibrated.
  const blocked = asset.status === "Overdue" || asset.status === "Out of Tolerance" || asset.status === "Needs Review";
  const pastDue = asset.dueDate && back && back > asset.dueDate && !asset.sealedSince;
  const save = () =>
    whileBusy(async () => {
      await withToast(api.checkOutAsset(asset.id, { personId, expectedReturn: back || undefined, note }), `${asset.id} checked out`);
      onClose();
    });
  return (
    <Modal open onRequestClose={onClose} size="sm" labelledBy="co-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="co-title" className="text-sm font-semibold text-zinc-100">
          Check out {asset.id}
        </h2>
        <Field label="Who's taking it" required>
          <Select aria-label="Person taking it" value={personId} onChange={(e) => setPersonId(e.target.value)}>
            <option value="">Pick a person…</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Due back" hint={`Blank = no set date. Default ${db.settings.loanDays} days (Settings › Reminders).`}>
          <TextInput aria-label="Due back" type="date" min={today} value={back} onChange={(e) => setBack(e.target.value)} />
        </Field>
        {blocked && <p className="text-rose-300">It's {asset.status.toLowerCase()}, so it can't be handed out until it's calibrated or reviewed.</p>}
        {pastDue && !blocked && <p className="text-amber-300/90">It's due for calibration on {fd(asset.dueDate)}, before it comes back.</p>}
        {asset.status === "Calibrate Before Use" && <p className="text-amber-300/90">This one should be calibrated before it's used.</p>}
        <Field label="Note">
          <TextArea aria-label="Check-out note" rows={2} placeholder="e.g. for the line 3 setup" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={busy || !personId || blocked} onClick={() => void save()} className={primary}>
            <ArrowUpFromLine className="w-3.5 h-3.5" /> Check out
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Take a gauge back, and say if it came back damaged. */
export function CheckInModal({ asset, onClose }: { asset: AssetView; onClose: () => void }) {
  const db = useDb();
  const fd = useFormatDate();
  const loan = api.openLoan(db, asset.id);
  const who = db.people.find((p) => p.id === loan?.personId)?.name;
  const [damaged, setDamaged] = useState(false);
  const [note, setNote] = useState("");
  const [busy, whileBusy] = useBusy();
  const save = () =>
    whileBusy(async () => {
      await withToast(api.checkInAsset(asset.id, { damaged, note }), `${asset.id} checked in`);
      onClose();
    });
  return (
    <Modal open onRequestClose={onClose} size="sm" labelledBy="ci-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="ci-title" className="text-sm font-semibold text-zinc-100">
          Check in {asset.id}
        </h2>
        {loan && (
          <p className="text-zinc-400">
            Out with {who ?? "someone"} since {fd(loan.outAt.slice(0, 10))}
            {loan.expectedReturn ? `, due back ${fd(loan.expectedReturn)}` : ""}.
          </p>
        )}
        <Toggle checked={damaged} onChange={setDamaged} label="It came back damaged" hint="Logs a Damage entry in its use log. Check it (or calibrate it) before it goes out again." />
        <Field label={damaged ? "What's damaged" : "Note"} required={damaged}>
          <TextArea aria-label="Check-in note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={busy || (damaged && !note.trim())} onClick={() => void save()} className={primary}>
            <ArrowDownToLine className="w-3.5 h-3.5" /> Check in
          </button>
        </div>
      </div>
    </Modal>
  );
}

function AddEventModal({ assetId, onClose }: { assetId: string; onClose: () => void }) {
  const db = useDb();
  const [kind, setKind] = useState<AssetEventKind>("Repair");
  const [date, setDate] = useState(todayLocal());
  const [description, setDescription] = useState("");
  const [cost, setCost] = useState("");
  const [busy, whileBusy] = useBusy();
  const costCents = cost.trim() ? parseMoney(cost) : undefined;
  const save = () =>
    whileBusy(async () => {
      await withToast(api.addAssetEvent(assetId, { kind, date, description, costCents: costCents ?? undefined }), `${kind} logged`);
      onClose();
    });
  return (
    <Modal open onRequestClose={onClose} size="sm" labelledBy="ev-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="ev-title" className="text-sm font-semibold text-zinc-100">
          Log something on {assetId}
        </h2>
        <div className="grid grid-cols-2 gap-3">
          <Field label="What">
            <Select aria-label="Event kind" value={kind} onChange={(e) => setKind(e.target.value as AssetEventKind)}>
              {api.ASSET_EVENT_KINDS.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </Select>
          </Field>
          <Field label="Date">
            <TextInput aria-label="Event date" type="date" max={todayLocal()} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Field label="What happened" required>
          <TextArea aria-label="What happened" rows={3} placeholder="e.g. replaced the anvil; dropped on the floor, frame bent" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={`Cost (${db.settings.currencySymbol})`} hint="Optional. Shows on the Costs tab." error={cost.trim() && costCents === null ? "Enter an amount, e.g. 45.00" : undefined}>
          <TextInput aria-label="Event cost" inputMode="decimal" className="font-mono w-32" value={cost} onChange={(e) => setCost(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={busy || !description.trim() || costCents === null} onClick={() => void save()} className={primary}>
            Log it
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** The asset's use log: loans (who had it, when, late or damaged) and logged events, newest first. */
export function UseLogPanel({ asset }: { asset: AssetView }) {
  const db = useDb();
  const fd = useFormatDate();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const canLog = can(db, "assets.edit") || can(db, "calibrate") || can(db, "loans");
  const canRemove = can(db, "assets.edit");
  const rows = useMemo(() => {
    const person = (id: string) => db.people.find((p) => p.id === id)?.name ?? id;
    const user = (id?: string) => (id ? db.users.find((u) => u.id === id)?.name ?? id : "");
    const out: { key: string; date: string; label: string; tone: string; text: string; by: string; cost?: number; eventId?: string }[] = [];
    for (const c of db.checkOuts.filter((x) => x.assetId === asset.id)) {
      const late = c.expectedReturn && (c.returnedAt ? c.returnedAt.slice(0, 10) : todayLocal()) > c.expectedReturn;
      out.push({
        key: c.id,
        date: c.outAt.slice(0, 10),
        label: c.returnedAt ? "Loan" : "Out now",
        tone: c.returnedAt ? (c.returnedDamaged ? "text-rose-300 border-rose-500/40" : "text-zinc-300 border-zinc-600") : late ? "text-rose-300 border-rose-500/40" : "text-sky-300 border-sky-500/40",
        text:
          `${person(c.personId)} · out ${fd(c.outAt.slice(0, 10))}` +
          (c.returnedAt ? ` · back ${fd(c.returnedAt.slice(0, 10))}` : c.expectedReturn ? ` · due back ${fd(c.expectedReturn)}` : "") +
          (late ? (c.returnedAt ? " (late)" : " (overdue)") : "") +
          (c.returnedDamaged ? " · came back damaged" : "") +
          (c.note ? ` · ${c.note}` : "") +
          (c.returnNote ? ` · ${c.returnNote}` : ""),
        by: [user(c.createdBy), c.returnedBy ? user(c.returnedBy) : ""].filter(Boolean).join(" / "),
      });
    }
    for (const e of db.assetEvents.filter((x) => x.assetId === asset.id && x.active)) {
      out.push({
        key: e.id,
        date: e.date,
        label: e.kind,
        tone: e.kind === "Damage" ? "text-rose-300 border-rose-500/40" : e.kind === "Repair" || e.kind === "Adjustment" ? "text-amber-300 border-amber-500/40" : "text-zinc-300 border-zinc-600",
        text: e.description,
        by: user(e.createdBy),
        cost: e.costCents,
        eventId: e.id,
      });
    }
    return out.sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key));
  }, [db, asset.id, fd]);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <p className="text-zinc-500">Who had it, and repairs, damage and inspections between calibrations.</p>
        <span className="flex-1" />
        {canLog && (
          <button type="button" onClick={() => setAdding(true)} className={`${btn} bg-zinc-800 hover:bg-zinc-700 text-zinc-200`}>
            <Plus className="w-3.5 h-3.5" /> Log a repair, damage…
          </button>
        )}
      </div>
      <div className="rounded-xl border border-zinc-800 divide-y divide-zinc-800/70">
        {rows.length === 0 && <p className="px-4 py-4 text-zinc-500">Nothing yet.</p>}
        {rows.map((r) => (
          <div key={r.key} className="px-4 py-2 grid grid-cols-[6rem_6.5rem_1fr_6rem_8rem_2rem] gap-3 items-center">
            <span className="font-mono text-zinc-400">{fd(r.date)}</span>
            <span className={`w-fit px-2 py-0.5 rounded-full border ${r.tone}`}>{r.label}</span>
            <span className="text-zinc-200 min-w-0 break-words">{r.text}</span>
            <span className="font-mono text-zinc-300 text-right">{r.cost ? formatMoney(r.cost, db.settings.currencySymbol) : ""}</span>
            <span className="text-zinc-500 truncate">{r.by}</span>
            <span>
              {r.eventId && canRemove && (
                <button type="button" aria-label="Remove entry" title="Remove (kept in the audit trail)" onClick={() => setRemoving(r.eventId!)} className="p-1.5 rounded text-zinc-500 hover:text-rose-300 hover:bg-zinc-800 cursor-pointer">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </span>
          </div>
        ))}
      </div>
      {adding && <AddEventModal assetId={asset.id} onClose={() => setAdding(false)} />}
      <ReasonModal
        open={removing !== null}
        title="Remove this entry?"
        message="It leaves the use log; the audit trail keeps it, with your reason."
        confirmLabel="Remove"
        onClose={() => setRemoving(null)}
        onSubmit={(reason) => withToast(api.removeAssetEvent(removing!, reason), "Removed")}
      />
    </div>
  );
}

export { Wrench as UseLogIcon };
