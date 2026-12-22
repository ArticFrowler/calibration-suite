import { useState } from "react";
import { X } from "lucide-react";
import type { CalendarEvent } from "../types/metrology";
import * as api from "../data/api";
import { Modal } from "./ui/Modal";
import { Field, TextArea, TextInput, Toggle } from "./ui/Field";
import { primary, quiet, secondary } from "./ui/buttons";
import { useBusy } from "../hooks/useBusy";
import { withToast } from "../utils/notify";

/** Adds or changes one plant-calendar event (shutdown, holiday, audit, open house…). */
export function CalendarEventModal({ event, date, onClose }: { event?: CalendarEvent; date: string; onClose: () => void }) {
  const [title, setTitle] = useState(event?.title ?? "");
  const [start, setStart] = useState(event?.start ?? date);
  const [end, setEnd] = useState(event?.end ?? "");
  const [closed, setClosed] = useState(event?.closed ?? false);
  const [note, setNote] = useState(event?.note ?? "");
  const [busy, whileBusy] = useBusy();

  const save = () =>
    whileBusy(async () => {
      await withToast(api.saveCalendarEvent({ title, start, end: end || undefined, closed, note, externalId: event?.externalId }, event?.id), event ? "Event saved" : "Event added");
      onClose();
    });
  const remove = () =>
    whileBusy(async () => {
      await withToast(api.removeCalendarEvent(event!.id), "Event taken off the calendar");
      onClose();
    });

  return (
    <Modal open onRequestClose={onClose} size="sm" labelledBy="event-title">
      <div className="p-5 space-y-4 text-xs">
        <div className="flex items-center">
          <h2 id="event-title" className="flex-1 text-sm font-semibold text-zinc-100">
            {event ? "Calendar event" : "Add to the calendar"}
          </h2>
          <button type="button" aria-label="Close" onClick={onClose} className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <Field label="Title" required>
          <TextInput aria-label="Event title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Summer shutdown" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts" required>
            <TextInput aria-label="Starts" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="Ends" hint="Blank for one day">
            <TextInput aria-label="Ends" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <Toggle checked={closed} onChange={setClosed} label="The plant is closed" hint="No calibration work is planned on these days." />
        <Field label="Note">
          <TextArea aria-label="Event note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {event?.externalId && <p className="text-zinc-500">Came from the company calendar; the next import may change it back.</p>}
        <div className="flex items-center gap-2 pt-1">
          {event && (
            <button type="button" disabled={busy} onClick={() => void remove()} className={quiet}>
              Take off the calendar
            </button>
          )}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={secondary}>
            Cancel
          </button>
          <button type="button" disabled={busy || !title.trim() || !start} onClick={() => void save()} className={primary}>
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}
