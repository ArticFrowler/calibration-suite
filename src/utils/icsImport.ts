/**
 * Reads plant-calendar events from a file the company exports: an iCalendar (.ics) file from
 * Outlook, Google Calendar and the like, or a CSV with Title / Start / End columns.
 */
import { normDate } from "./sync";
import { parseCsv } from "./csv";

export interface ImportedEvent {
  externalId?: string;
  title: string;
  start: string;
  end?: string;
  note?: string;
  closed: boolean;
}

/** Words in a title that mean the plant is shut that day. */
const CLOSED_WORDS = /\b(holiday|shutdown|shut down|closed|closure|plant off|day off|christmas|thanksgiving|new year|independence|memorial|labor day)\b/i;

const unfold = (text: string) => text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
const unescape = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1").trim();

/** YYYYMMDD or YYYYMMDDTHHMMSS(Z) → YYYY-MM-DD. */
const icsDate = (v: string) => {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(v.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
};

const dayBefore = (iso: string) => {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function parseIcs(text: string): ImportedEvent[] {
  const out: ImportedEvent[] = [];
  for (const block of unfold(text).split("BEGIN:VEVENT").slice(1)) {
    const body = block.split("END:VEVENT")[0];
    const props = new Map<string, { value: string; params: string }>();
    for (const line of body.split("\n")) {
      const i = line.indexOf(":");
      if (i < 0) continue;
      const [name, ...params] = line.slice(0, i).split(";");
      if (!props.has(name.toUpperCase())) props.set(name.toUpperCase(), { value: line.slice(i + 1), params: params.join(";") });
    }
    const start = icsDate(props.get("DTSTART")?.value ?? "");
    const title = unescape(props.get("SUMMARY")?.value ?? "");
    if (!start || !title) continue;
    if (/^cancel/i.test(props.get("STATUS")?.value ?? "")) continue;
    const endRaw = props.get("DTEND");
    let end = endRaw ? icsDate(endRaw.value) : undefined;
    // An all-day event's DTEND is the day after its last day.
    if (end && endRaw && (/VALUE=DATE(?!-)/i.test(endRaw.params) || /^\d{8}$/.test(endRaw.value.trim()))) end = dayBefore(end);
    if (end && end <= start) end = undefined;
    const note = props.get("DESCRIPTION") ? unescape(props.get("DESCRIPTION")!.value) : undefined;
    out.push({ externalId: props.get("UID")?.value.trim() || undefined, title, start, end, note: note || undefined, closed: CLOSED_WORDS.test(title) || /^OOF$/i.test(props.get("X-MICROSOFT-CDO-BUSYSTATUS")?.value.trim() ?? "") });
  }
  return out;
}

const pick = (row: Record<string, string>, names: string[]) => {
  const keys = Object.keys(row);
  for (const n of names) {
    const k = keys.find((x) => x.trim().toLowerCase() === n);
    if (k && row[k]?.trim()) return row[k].trim();
  }
  return undefined;
};

export function parseEventCsv(text: string): ImportedEvent[] {
  const [head, ...body] = parseCsv(text);
  if (!head) return [];
  const rows = body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
  const out: ImportedEvent[] = [];
  for (const row of rows) {
    const title = pick(row, ["title", "subject", "summary", "event", "name", "description"]);
    const start = normDate(pick(row, ["start", "start date", "date", "from", "begin"]));
    if (!title || !start) continue;
    let end = normDate(pick(row, ["end", "end date", "to", "until"]));
    if (end && end < start) end = undefined;
    // A "Closed" column decides; without one, the title does.
    const closedText = pick(row, ["closed", "plant closed", "shutdown", "day off"]);
    const closed = closedText !== undefined ? /^(y|yes|true|1|x)$/i.test(closedText) : CLOSED_WORDS.test(title);
    out.push({ externalId: pick(row, ["id", "uid", "event id"]), title, start, end: end === start ? undefined : end, note: pick(row, ["note", "notes", "details", "comment"]), closed });
  }
  return out;
}

export function parseEventsFile(name: string, text: string): ImportedEvent[] {
  return /\.ics$/i.test(name) || /BEGIN:VCALENDAR/.test(text) ? parseIcs(text) : parseEventCsv(text);
}
