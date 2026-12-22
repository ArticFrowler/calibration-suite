/**
 * Alerts (D12), worked out from the data by one function, never typed in or stored, so they
 * can't go stale. The bell, the startup summary and (later) desktop notifications all use it.
 *
 * Kinds so far (step 6): Overdue, Out of tolerance, Needs review, Coming due.
 * Also: standards and uncertainty tables (9), contractors (7), invoices (14); backups come with step 15.
 */
import { sealedLimit } from "../utils/status";
import { Alert, AlertDismissal, AlertHandled, AlertKind } from "../types/metrology";
import { daysBetween } from "../utils/dates";
import { formatMoney } from "../utils/purchasing";
import { DbState } from "./store";
import { buildAssetView } from "./views";

/** Which alerts belong together for one item: a new key in the same family replaces the old one. */
export function alertFamily(a: Pick<Alert, "kind" | "target">): string {
  const group = a.kind === "Overdue" || a.kind === "Coming due" ? "due" : a.kind;
  return `${group}:${a.target.type}:${a.target.id}`;
}

export function computeAlerts(db: DbState, today: string): Alert[] {
  const s = db.settings;
  const off = new Set<AlertKind>(s.alertKindsOff);
  const out: Alert[] = [];

  for (const asset of db.assets) {
    if (asset.lifecycle !== "Active" || asset.calRequirement === "No calibration required") continue;
    const v = buildAssetView(db, asset, today);
    const target = { type: "Asset" as const, id: asset.id };

    if (asset.lastResult === "Fail") {
      out.push({
        key: `oot:${asset.id}:${asset.lastCal}`,
        kind: "Out of tolerance",
        severity: 1,
        title: `${asset.id} failed its last calibration`,
        detail: `${asset.name} · calibrated ${asset.lastCal}`,
        target,
      });
    }
    if (asset.needsReview) {
      out.push({
        key: `review:${asset.id}:${asset.lastCal}`,
        kind: "Needs review",
        severity: 2,
        title: `${asset.id} needs review`,
        detail: `${asset.name} · calibrated ${asset.lastCal}`,
        target,
      });
    }

    // Sealed: no due date runs; only the seal time limit matters.
    if (asset.sealedSince) {
      if (v.status === "Overdue" || v.status === "Due Soon") {
        const limit = sealedLimit(asset.sealedSince, s.sealedMaxAmount, s.sealedMaxUnit);
        out.push({
          key: `sealed:${asset.id}:${asset.sealedSince}`,
          kind: v.status === "Overdue" ? "Overdue" : "Coming due",
          severity: v.status === "Overdue" ? 0 : 1,
          title: `${asset.id} ${v.status === "Overdue" ? "has been sealed too long" : "reaches its sealed time limit soon"}`,
          detail: `${asset.name} · sealed ${asset.sealedSince}, limit ${limit}`,
          target,
        });
      }
      continue;
    }

    const days = asset.dueDate ? daysBetween(today, asset.dueDate) : null;
    if (days === null || days < 0) {
      const ago = days === null ? "no due date" : `due ${asset.dueDate}, ${-days} day${days === -1 ? "" : "s"} ago`;
      out.push({
        key: `overdue:${asset.id}:${asset.dueDate}`,
        kind: "Overdue",
        severity: 0,
        title: `${asset.id} is overdue`,
        detail: `${asset.name} · ${ago}`,
        target,
      });
      continue;
    }

    // Lead time: standards and outside-cal assets get longer notice (planning, shipping).
    const lead = Math.max(
      s.reminderLeadDays,
      asset.isStandard ? s.standardsLeadDays : 0,
      asset.calibrationProvider === "External" ? s.outsideCalLeadDays : 0
    );
    const when = days === 0 ? "due today" : `due ${asset.dueDate}, in ${days} day${days === 1 ? "" : "s"}`;
    const extra = [
      v.calibrationProvider === "External" ? `outside cal${v.contractorName ? ` (${v.contractorName})` : ""}` : "",
      asset.isStandard ? "reference standard" : "",
    ]
      .filter(Boolean)
      .join(", ");
    if (s.secondReminderDays > 0 && days <= s.secondReminderDays) {
      // A second, closer reminder has its own key, so it shows again even if the first was dismissed.
      out.push({
        key: `due2:${asset.id}:${asset.dueDate}`,
        kind: "Coming due",
        severity: 3,
        title: `${asset.id} is ${days === 0 ? "due today" : `due in ${days} day${days === 1 ? "" : "s"}`}`,
        detail: `${asset.name} · ${when}${extra ? ` · ${extra}` : ""}`,
        target,
      });
    } else if (days <= lead) {
      out.push({
        key: `due1:${asset.id}:${asset.dueDate}`,
        kind: "Coming due",
        severity: 4,
        title: `${asset.id} is coming due`,
        detail: `${asset.name} · ${when}${extra ? ` · ${extra}` : ""}`,
        target,
      });
    }
  }

  // Contractor accreditations expiring or expired (only ones an active contractor holds).
  for (const c of db.contractors) {
    if (!c.active) continue;
    for (const h of c.accreditationsHeld) {
      if (!h.expiryDate) continue;
      const left = daysBetween(today, h.expiryDate);
      if (left === null || left > s.accreditationWarnDays) continue;
      const name = db.accreditations.find((x) => x.id === h.accreditationId)?.name ?? "Accreditation";
      const expired = left < 0;
      out.push({
        key: `acc:${c.id}:${h.accreditationId}:${h.expiryDate}:${expired ? "x" : "w"}`,
        kind: "Contractor accreditation",
        severity: expired ? 2 : 5,
        title: `${c.name}: ${name} ${expired ? "has expired" : "expires soon"}`,
        detail: `${expired ? "Expired" : "Expires"} ${h.expiryDate}${h.certNumber ? ` · cert ${h.certNumber}` : ""}`,
        target: { type: "Contractor", id: c.id },
      });
    }
  }

  // Assets out at a contractor longer than expected.
  for (const so of db.sendOuts) {
    if (!so.active || so.status === "Received" || so.status === "Cancelled") continue;
    const contractor = db.contractors.find((c) => c.id === so.contractorId);
    const late = so.expectedReturn
      ? daysBetween(so.expectedReturn, today)
      : (daysBetween(so.sentDate, today) ?? 0) - s.contractorReturnDays;
    if (late === null || late <= 0) continue;
    for (const line of so.lines) {
      if (line.receivedAt || line.cancelledReason) continue;
      out.push({
        key: `late:${so.id}:${line.assetId}`,
        kind: "At contractor too long",
        severity: 5,
        title: `${line.assetId} is late back from ${contractor?.name ?? "the contractor"}`,
        detail: `${so.number} · sent ${so.sentDate}${so.expectedReturn ? ` · expected ${so.expectedReturn}` : ""} · ${late} day${late === 1 ? "" : "s"} late`,
        target: { type: "Contractor", id: so.contractorId },
      });
    }
  }

  // Invoices (Part F): unpaid and overdue or due soon. Record keeping only; nothing pays itself.
  for (const inv of db.invoices) {
    if (!inv.active || inv.status === "Paid" || inv.status === "Void") continue;
    const left = daysBetween(today, inv.dueDate);
    if (left === null || left > s.invoiceDueSoonDays) continue;
    const vendor = db.contractors.find((c) => c.id === inv.vendorId)?.name ?? "vendor";
    const amount = formatMoney(inv.amountCents, s.currencySymbol);
    out.push({
      key: `inv:${inv.id}:${inv.dueDate}:${left < 0 ? "x" : "w"}`,
      kind: "Invoice",
      severity: left < 0 ? 3 : 6,
      title: left < 0 ? `Invoice ${inv.invoiceNumber} is overdue` : `Invoice ${inv.invoiceNumber} is due ${left === 0 ? "today" : `in ${left} day${left === 1 ? "" : "s"}`}`,
      detail: `${vendor} · ${amount} · due ${inv.dueDate} · ${inv.status}`,
      target: { type: "Invoice", id: inv.id },
    });
  }

  // Backups (desktop app): none yet, or none for twice the automatic interval (at least two days).
  if (db.system?.desktop && !off.has("Backup") && s.backupEveryHours > 0) {
    const last = db.system.lastBackupAt ?? db.system.createdAt; // a new database gets the same grace
    const ageH = last ? (Date.parse(`${today}T12:00:00`) - Date.parse(last.replace(" ", "T"))) / 3600_000 : Infinity;
    if (ageH > Math.max(48, 2 * s.backupEveryHours))
      out.push({
        key: `backup:${last ?? "never"}`,
        kind: "Backup",
        severity: 4,
        title: db.system.lastBackupAt ? `No backup since ${db.system.lastBackupAt.slice(0, 10)}` : "No backup yet",
        detail: "Settings › Data and backups: back up now, or check the backup folder is reachable.",
        target: { type: "Settings", id: "data" },
      });
  }

  // Gauges lent out and not back by the date they were due.
  for (const c of db.checkOuts) {
    if (c.returnedAt || !c.expectedReturn || c.expectedReturn >= today) continue;
    const asset = db.assets.find((a) => a.id === c.assetId);
    if (!asset) continue;
    const who = db.people.find((p) => p.id === c.personId)?.name ?? "someone";
    const late = daysBetween(c.expectedReturn, today) ?? 0;
    out.push({
      key: `loan:${c.id}:${c.expectedReturn}`,
      kind: "Loan overdue",
      severity: 2,
      title: `${asset.id} is ${late} day${late === 1 ? "" : "s"} late back`,
      detail: `${asset.name} · checked out to ${who}, due back ${c.expectedReturn}`,
      target: { type: "Asset", id: asset.id },
    });
  }

  return out
    .filter((a) => !off.has(a.kind))
    .sort((a, b) => a.severity - b.severity || a.title.localeCompare(b.title));
}

export interface RecentAlert {
  key: string;
  kind: AlertKind;
  title: string;
  how: "Handled" | "Dismissed";
  userId: string;
  at: string;
}

/** Alerts handled or dismissed within the Settings window, newest first. */
export function recentAlerts(
  dismissals: AlertDismissal[],
  handled: AlertHandled[],
  today: string,
  windowDays: number
): RecentAlert[] {
  const inWindow = (at: string) => {
    const d = daysBetween(at.slice(0, 10), today);
    return d !== null && d <= windowDays;
  };
  return [
    ...dismissals.filter((d) => inWindow(d.at)).map((d) => ({ ...d, how: "Dismissed" as const })),
    ...handled.filter((h) => inWindow(h.at)).map((h) => ({ ...h, how: "Handled" as const })),
  ].sort((a, b) => b.at.localeCompare(a.at));
}
