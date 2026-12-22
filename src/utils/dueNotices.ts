/**
 * Due notices: for each department, the gauges that are overdue or coming due, worded as one
 * email to the department (its notice address, else its head) with the gauges' owners copied.
 */
import type { AppSettings, AssetView, Department, Person } from "../types/metrology";
import { daysBetween } from "./dates";

export interface NoticeGauge {
  id: string;
  name: string;
  dueDate?: string;
  /** Negative = overdue by that many days. */
  daysLeft: number | null;
  location: string;
  owner: string;
  inHouse: boolean;
}

export interface Notice {
  departmentId: string;
  department: string;
  to: string[];
  cc: string[];
  overdue: NoticeGauge[];
  dueSoon: NoticeGauge[];
  subject: string;
  text: string;
  html: string;
  /** Why it can't go (no address). */
  problem?: string;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const validEmail = (e?: string) => !!e && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e.trim());

export function buildNotices(
  views: AssetView[],
  lists: { departments: Department[]; people: Person[] },
  settings: Pick<AppSettings, "noticeDays" | "noticeCcOwners" | "companyName">,
  today: string,
  formatDate: (d: string) => string
): Notice[] {
  const within = Math.max(0, settings.noticeDays);
  const due = views.filter((a) => a.lifecycle === "Active" && a.calRequirement !== "No calibration required" && a.dueDate);
  const byDept = new Map<string, AssetView[]>();
  for (const a of due) {
    const d = daysBetween(today, a.dueDate!);
    if (d === null || d > within) continue;
    const k = a.departmentId ?? "";
    byDept.set(k, [...(byDept.get(k) ?? []), a]);
  }
  const out: Notice[] = [];
  for (const [deptId, list] of byDept) {
    const dept = lists.departments.find((d) => d.id === deptId);
    const head = lists.people.find((p) => p.id === dept?.headPersonId);
    const to = [dept?.email, head?.email].filter(validEmail).slice(0, 1) as string[];
    const owners = settings.noticeCcOwners
      ? [...new Set(list.map((a) => lists.people.find((p) => p.id === a.ownerPersonId)?.email).filter(validEmail) as string[])].filter((e) => !to.includes(e))
      : [];
    const gauge = (a: AssetView): NoticeGauge => ({
      id: a.id,
      name: a.name,
      dueDate: a.dueDate,
      daysLeft: daysBetween(today, a.dueDate!),
      location: a.location,
      owner: a.toolOwner,
      inHouse: a.calibrationProvider !== "External",
    });
    const sorted = [...list].sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""));
    const overdue = sorted.filter((a) => (daysBetween(today, a.dueDate!) ?? 0) < 0).map(gauge);
    const dueSoon = sorted.filter((a) => (daysBetween(today, a.dueDate!) ?? 0) >= 0).map(gauge);
    const name = dept?.name ?? "No department";
    const subject = `Gauges due for calibration: ${name} (${overdue.length ? `${overdue.length} overdue, ` : ""}${dueSoon.length} coming due)`;
    const when = (g: NoticeGauge) =>
      g.daysLeft === null ? "" : g.daysLeft < 0 ? `${-g.daysLeft} day${g.daysLeft === -1 ? "" : "s"} overdue` : g.daysLeft === 0 ? "due today" : `in ${g.daysLeft} day${g.daysLeft === 1 ? "" : "s"}`;
    const line = (g: NoticeGauge) => `  ${g.id}  ${g.name} — due ${g.dueDate ? formatDate(g.dueDate) : "?"} (${when(g)})${g.location ? ` · ${g.location}` : ""}${g.owner ? ` · ${g.owner}` : ""}`;
    const text = [
      `Hello,`,
      ``,
      `These ${name} gauges are overdue or come due for calibration within ${within} days. Please bring them to the calibration lab (or contact us) so they can be calibrated before they're used past their due date.`,
      ...(overdue.length ? ["", `OVERDUE — do not use until calibrated (${overdue.length}):`, ...overdue.map(line)] : []),
      ...(dueSoon.length ? ["", `Coming due (${dueSoon.length}):`, ...dueSoon.map(line)] : []),
      ``,
      `Thank you,`,
      settings.companyName ? `${settings.companyName} calibration` : `Calibration`,
    ].join("\n");
    const rows = (gs: NoticeGauge[], tone: string) =>
      gs
        .map(
          (g) =>
            `<tr><td style="padding:3px 10px 3px 0;font-family:monospace">${esc(g.id)}</td><td style="padding:3px 10px 3px 0">${esc(g.name)}</td><td style="padding:3px 10px 3px 0;color:${tone}">${esc(g.dueDate ? formatDate(g.dueDate) : "?")} · ${esc(when(g))}</td><td style="padding:3px 10px 3px 0">${esc(g.location)}</td><td style="padding:3px 0">${esc(g.owner)}</td></tr>`
        )
        .join("");
    const table = (title: string, gs: NoticeGauge[], tone: string) =>
      gs.length
        ? `<h3 style="margin:16px 0 6px;font-size:14px;color:${tone}">${esc(title)} (${gs.length})</h3><table style="border-collapse:collapse;font-size:13px"><tr style="text-align:left;color:#666"><th>Gauge</th><th>Description</th><th>Due</th><th>Location</th><th>Owner</th></tr>${rows(gs, tone)}</table>`
        : "";
    const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222"><p>Hello,</p><p>These <b>${esc(name)}</b> gauges are overdue or come due for calibration within ${within} days. Please bring them to the calibration lab (or contact us) so they can be calibrated before they're used past their due date.</p>${table("Overdue: do not use until calibrated", overdue, "#c2410c")}${table("Coming due", dueSoon, "#a16207")}<p style="margin-top:18px">Thank you,<br>${esc(settings.companyName ? `${settings.companyName} calibration` : "Calibration")}</p></div>`;
    out.push({
      departmentId: deptId,
      department: name,
      to,
      cc: owners,
      overdue,
      dueSoon,
      subject,
      text,
      html,
      problem: to.length || owners.length ? undefined : dept ? `${name} has no email: set one in Lists → Departments (or give its head an email).` : "These gauges have no department.",
    });
  }
  return out.sort((a, b) => b.overdue.length - a.overdue.length || a.department.localeCompare(b.department));
}

/** A mailto: link for a notice; long lists are cut to stay under what mail apps accept. */
export function mailtoFor(n: Notice, max = 1800): string {
  let body = n.text;
  if (encodeURIComponent(body).length > max) {
    const lines = body.split("\n");
    while (lines.length > 6 && encodeURIComponent(lines.join("\n")).length > max - 120) lines.splice(lines.length - 4, 1);
    body = `${lines.join("\n")}\n\n(List shortened: see Calibration Suite for every gauge.)`;
  }
  const q = [`subject=${encodeURIComponent(n.subject)}`, ...(n.cc.length ? [`cc=${encodeURIComponent(n.cc.join(","))}`] : []), `body=${encodeURIComponent(body)}`].join("&");
  return `mailto:${n.to.map(encodeURIComponent).join(",")}?${q}`;
}
