import { useBusy } from "../hooks/useBusy";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Bell, Building, CalendarDays, Check, Clock, FolderOpen, Gauge, HardDrive, ImagePlus, LayoutDashboard, List, Mail, Palette, RotateCcw, ShoppingCart, Info, Tag, Trash2, UserRound, Users, X } from "lucide-react";
import { EmailSettings } from "../components/settings/EmailSettings";
import { LabelSettings } from "../components/settings/LabelSettings";
import { OverviewSettings } from "../components/settings/OverviewSettings";
import { AlertKind, AppSettings, DateFormat, DueDateStyle, PAYMENT_TERMS, PaymentTerms } from "../types/metrology";
import { Field, Select, TextInput, Toggle } from "../components/ui/Field";
import { ACCENTS, applyAppearance } from "../utils/theme";
import { SEED_SETTINGS } from "../mocks/seed";
import { LocationsManager } from "../components/LocationsManager";
import { DataBackupsPanel, pickBackupFolder } from "../components/DataBackupsPanel";
import { cleanUpHistory, isDesktop } from "../data/persist";
import { ListManager } from "../components/ListsManager";
import { TaxonomyModal } from "../components/TaxonomyModal";
import { useDb } from "../data/hooks";
import { can } from "../data/permissions";
import type { DbState } from "../data/store";
import type { Permission } from "../types/metrology";
import { MyAccountPanel, UsersRolesPanel } from "../components/UsersRolesPanel";
import { StoragePanel } from "../components/StoragePanel";
import { AboutPanel } from "../components/AboutPanel";
import { useFileUrl } from "../data/files";
import * as api from "../data/api";
import { formatDisplayDate, todayLocal } from "../utils/dates";
import { notify, withToast } from "../utils/notify";
import { useConfirm } from "../components/ui/Confirm";

interface Props {
  settings: AppSettings;
  /** Saves changed settings; rejects with a message on failure. */
  onSave: (patch: Partial<AppSettings>) => Promise<unknown>;
}

// ---------------------------------------------------------------------------------------------
// Number settings: typed as text, checked, then saved as numbers.
// ---------------------------------------------------------------------------------------------

interface NumSpec {
  min: number;
  max: number;
  /** Whole numbers only. */
  int?: boolean;
  /** Shown ×100 (PoC levels are stored as 0.95 and typed as 95). */
  percent?: boolean;
  /** Lower bound is exclusive. */
  above?: boolean;
}

const NUM = {
  dueSoonDays: { min: 1, max: 365, int: true },
  reminderLeadDays: { min: 0, max: 365, int: true },
  secondReminderDays: { min: 0, max: 365, int: true },
  standardsLeadDays: { min: 0, max: 365, int: true },
  outsideCalLeadDays: { min: 0, max: 365, int: true },
  accreditationWarnDays: { min: 0, max: 365, int: true },
  contractorReturnDays: { min: 1, max: 365, int: true },
  alertRecentDays: { min: 1, max: 365, int: true },
  muK: { min: 1, max: 3 },
  turMinimum: { min: 0, max: 20 },
  pocWarnLevel: { min: 50, max: 100, percent: true, above: true },
  pocReviewLevel: { min: 50, max: 100, percent: true, above: true },
  idleAutosaveMinutes: { min: 1, max: 120, int: true },
  planWeeksAhead: { min: 1, max: 26, int: true },
  dayLimitItems: { min: 1, max: 200, int: true },
  dayHours: { min: 0, max: 24 },
  maxEarlyDays: { min: 0, max: 90, int: true },
  invoiceDueSoonDays: { min: 0, max: 90, int: true },
  laborRatePerHour: { min: 0, max: 1000 },
  backupEveryHours: { min: 0, max: 720, int: true },
  backupKeep: { min: 1, max: 1000, int: true },
  loanDays: { min: 1, max: 365, int: true },
  retentionYears: { min: 0, max: 100, int: true },
  sealedMaxAmount: { min: 0, max: 3650, int: true },
  smtpPort: { min: 1, max: 65535, int: true },
  noticeDays: { min: 0, max: 365, int: true },
} satisfies Record<string, NumSpec>;
type NumKey = keyof typeof NUM;
const NUM_KEYS = Object.keys(NUM) as NumKey[];

const toText = (s: AppSettings) =>
  Object.fromEntries(NUM_KEYS.map((k) => [k, String((NUM[k] as NumSpec).percent ? Math.round((s[k] as number) * 1000) / 10 : s[k])])) as Record<NumKey, string>;

function checkNum(k: NumKey, text: string): string | null {
  const sp: NumSpec = NUM[k];
  const v = Number(text);
  if (text.trim() === "" || !Number.isFinite(v)) return "Enter a number.";
  if (sp.int && !Number.isInteger(v)) return "Whole numbers only.";
  if (sp.above ? v <= sp.min : v < sp.min) return `${sp.above ? "Above" : "At least"} ${sp.min}${sp.percent ? "%" : ""}.`;
  if (v > sp.max) return `At most ${sp.max}${sp.percent ? "%" : ""}.`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------

const SECTIONS = [
  { id: "account", label: "Your account", icon: UserRound },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "company", label: "Company", icon: Building },
  { id: "calibration", label: "Calibration", icon: Gauge },
  { id: "reminders", label: "Reminders and time windows", icon: Clock },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "calendar", label: "Calendar", icon: CalendarDays },
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "email", label: "Email", icon: Mail },
  { id: "labels", label: "Labels", icon: Tag },
  { id: "purchasing", label: "Purchasing", icon: ShoppingCart },
  { id: "data", label: "Data and backups", icon: HardDrive },
  { id: "lists", label: "Lists", icon: List },
  { id: "users", label: "Users and roles", icon: Users },
  { id: "about", label: "About", icon: Info },
] as const;

/** What each section needs. Your account is everyone's. */
const SECTION_NEEDS: Record<string, Permission[]> = {
  lists: ["lists"],
  users: ["users"],
  data: ["backups", "settings"],
};
const sectionOpen = (db: DbState, id: string) => id === "account" || id === "about" || (SECTION_NEEDS[id] ?? ["settings"]).some((p) => can(db, p));

/** Which settings each section's "Reset to defaults" puts back. */
const SECTION_KEYS: Record<string, (keyof AppSettings)[]> = {
  appearance: ["theme", "accent", "textScale", "fontFamily", "boldText", "reduceMotion", "dateFormat", "landingTab"],
  calibration: ["uncertaintyOn", "pocOn", "pocWarnLevel", "pocReviewLevel", "muK", "turMinimum", "idleAutosaveMinutes", "sealedMaxAmount", "sealedMaxUnit", "finalizeCheck"],
  reminders: [
    "dueSoonDays",
    "reminderLeadDays",
    "secondReminderDays",
    "standardsLeadDays",
    "outsideCalLeadDays",
    "startupSummary",
    "defaultDueDateStyle",
    "accreditationWarnDays",
    "contractorReturnDays",
    "loanDays",
  ],
  notifications: ["alertKindsOff", "alertPopups", "alertRecentDays"],
  purchasing: ["defaultPaymentTerms", "invoiceDueSoonDays", "currencySymbol", "laborRatePerHour"],
  data: ["backupFolder", "backupEveryHours", "backupKeep", "retentionYears"],
  overview: ["overviewBoxes", "overviewByRole"],
  email: ["emailMode", "noticeDays", "noticeCcOwners", "smtpHost", "smtpPort", "smtpSecurity", "smtpUser", "smtpFrom"],
  labels: ["label"],
  calendar: ["planWeeksAhead", "dayLimitItems", "dayHours", "maxEarlyDays", "workDays", "unavailableDays"],
};

const ALERT_KINDS: { kind: AlertKind; hint: string }[] = [
  { kind: "Overdue", hint: "Past its due date" },
  { kind: "Coming due", hint: "Inside the reminder lead time" },
  { kind: "Out of tolerance", hint: "Found out of tolerance on its last calibration" },
  { kind: "Needs review", hint: "Flagged readings waiting for review" },
  { kind: "Standard not usable", hint: "A standard that's due, out or flagged" },
  { kind: "Uncertainty table", hint: "A standard's table missing, out of date or due for review" },
  { kind: "Contractor accreditation", hint: "A contractor's accreditation expiring or expired" },
  { kind: "At contractor too long", hint: "Out past the expected return" },
  { kind: "Invoice", hint: "Unpaid invoices overdue or due soon" },
  { kind: "Loan overdue", hint: "A checked-out gauge past its return date" },
  { kind: "Backup", hint: "No backup for longer than the automatic backup setting allows" },
];

const DATE_FORMATS: DateFormat[] = ["2026-12-18", "12/18/2026", "18/12/2026", "Dec 18, 2026"];
const LANDING: { value: AppSettings["landingTab"]; label: string }[] = [
  { value: "dashboard", label: "Overview" },
  { value: "review", label: "Needs Review" },
  { value: "assets", label: "Assets" },
  { value: "calendar", label: "Calendar" },
];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Settings (D8). Opened from the gear at the bottom left of the sidebar.
 *
 * Sections down the left; everything above Lists is one form with a save bar that appears when
 * something has changed. Appearance previews live and goes back if you leave without saving. Each
 * section has "Reset to defaults" (still needs Save). The lists, users and the company logo save as
 * soon as they're changed. Every saved change is logged.
 */
export function SettingsPage({ settings, onSave }: Props) {
  const db = useDb();
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [text, setText] = useState(() => toText(settings));
  const [newOff, setNewOff] = useState("");
  const [saving, whileBusy] = useBusy();
  const [saved, setSaved] = useState(false);
  const [typesOpen, setTypesOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const confirm = useConfirm();
  const [active, setActive] = useState<string>("appearance");
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  // Live preview of appearance; put the saved look back when leaving the page.
  useEffect(() => {
    applyAppearance(draft);
  }, [draft]);
  useEffect(() => () => applyAppearance(settings), [settings]);

  // Highlight the section in view.
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setActive(top.target.id);
      },
      { rootMargin: "-80px 0px -60% 0px" }
    );
    Object.values(sectionRefs.current).forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) =>
    setDraft((d) => {
      const next = { ...d, [k]: v };
      // Never PoC without uncertainty (D8): uncertainty off turns PoC off; on leaves PoC off.
      if (k === "uncertaintyOn" && !v) next.pocOn = false;
      return next;
    });
  const setNum = (k: NumKey, v: string) => setText((t) => ({ ...t, [k]: v }));

  const errors = useMemo(() => {
    const e: Partial<Record<NumKey | "workDays" | "currencySymbol" | "label", string>> = {};
    for (const k of NUM_KEYS) {
      const err = checkNum(k, text[k]);
      if (err) e[k] = err;
    }
    if (!e.pocWarnLevel && !e.pocReviewLevel && Number(text.pocReviewLevel) > Number(text.pocWarnLevel)) e.pocReviewLevel = "Can't be above the Warning level.";
    if (!e.secondReminderDays && Number(text.secondReminderDays) > 0 && Number(text.secondReminderDays) >= Number(text.reminderLeadDays))
      e.secondReminderDays = "Should be shorter than the first reminder.";
    if (!draft.workDays.length) e.workDays = "Pick at least one work day.";
    if (!draft.currencySymbol.trim()) e.currencySymbol = "Enter a currency symbol.";
    if (!draft.label.fields.length && !draft.label.heading.trim()) e.label = "Put at least one line on the label.";
    return e;
  }, [text, draft.workDays, draft.currencySymbol, draft.label]);
  const errorCount = Object.keys(errors).length;

  /** The draft with numbers parsed (only meaningful when there are no errors). */
  const merged = useMemo<AppSettings>(() => {
    const out = { ...draft };
    for (const k of NUM_KEYS) {
      const v = Number(text[k]);
      if (Number.isFinite(v)) (out as Record<string, unknown>)[k] = (NUM[k] as NumSpec).percent ? v / 100 : v;
    }
    out.companyName = draft.companyName.trim();
    out.companyAddress = draft.companyAddress.trim();
    out.companyLogoId = settings.companyLogoId;
    return out;
  }, [draft, text, settings.companyLogoId]);

  const changedKeys = (Object.keys(merged) as (keyof AppSettings)[]).filter((k) => JSON.stringify(merged[k]) !== JSON.stringify(settings[k]));
  const dirty = changedKeys.length > 0;

  const resetSection = (id: string) => {
    const keys = SECTION_KEYS[id] ?? [];
    setDraft((d) => {
      const next = { ...d };
      for (const k of keys) (next as Record<string, unknown>)[k] = SEED_SETTINGS[k];
      return next;
    });
    setText((t) => {
      const fresh = toText(SEED_SETTINGS);
      const next = { ...t };
      for (const k of keys) if (k in fresh) next[k as NumKey] = fresh[k as NumKey];
      return next;
    });
  };

  const discard = () => {
    setDraft(settings);
    setText(toText(settings));
  };

  const save = () =>
    whileBusy(async () => {
      if (!dirty || saving || errorCount) return;
      const patch = Object.fromEntries(changedKeys.map((k) => [k, merged[k]])) as Partial<AppSettings>;
      await onSave(patch);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    });

  // Settings saved elsewhere (a day off from the Calendar, a save here) flow into fields you
  // haven't touched; your unsaved edits stay.
  const prevSettings = useRef(settings);
  useEffect(() => {
    const prev = prevSettings.current;
    if (prev === settings) return;
    setDraft((d) => {
      const next = { ...d };
      for (const k of Object.keys(settings) as (keyof AppSettings)[])
        if (JSON.stringify(d[k]) === JSON.stringify(prev[k])) (next as Record<string, unknown>)[k] = settings[k];
      return next;
    });
    setText((t) => {
      const before = toText(prev);
      const after = toText(settings);
      const next = { ...t };
      for (const k of NUM_KEYS) if (t[k] === before[k]) next[k] = after[k];
      return next;
    });
    prevSettings.current = settings;
  }, [settings]);

  const num = (k: NumKey, label: string, hint?: React.ReactNode, disabled?: boolean) => (
    <Field label={label} hint={hint} error={errors[k]}>
      <TextInput inputMode="decimal" disabled={disabled} value={text[k]} onChange={(e) => setNum(k, e.target.value)} className="font-mono" aria-invalid={Boolean(errors[k])} />
    </Field>
  );

  const section = (id: (typeof SECTIONS)[number]["id"], children: React.ReactNode, opts?: { reset?: boolean; note?: React.ReactNode }) => {
    if (!sectionOpen(db, id)) return null;
    const meta = SECTIONS.find((s) => s.id === id)!;
    const Icon = meta.icon;
    return (
      <section
        id={id}
        ref={(el) => {
          sectionRefs.current[id] = el;
        }}
        className="scroll-mt-6 p-5 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-4"
      >
        <div className="flex items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 font-semibold uppercase tracking-wider text-zinc-300">
            <Icon className="w-4 h-4 text-indigo-400" />
            {meta.label}
          </h3>
          {opts?.reset && (
            <button
              type="button"
              onClick={() => resetSection(id)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset to defaults
            </button>
          )}
        </div>
        {opts?.note && <p className="text-zinc-500 -mt-2">{opts.note}</p>}
        {children}
      </section>
    );
  };

  const logoUrl = useFileUrl(settings.companyLogoId);
  const today = todayLocal();

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[14rem_minmax(0,1fr)] gap-6 text-xs">
      {/* Section menu */}
      <nav className="hidden lg:block">
        <ul className="sticky top-0 space-y-0.5">
          {SECTIONS.filter((s) => sectionOpen(db, s.id)).map((s) => {
            const Icon = s.icon;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => sectionRefs.current[s.id]?.scrollIntoView({ behavior: draft.reduceMotion ? "auto" : "smooth", block: "start" })}
                  className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-left cursor-pointer ${
                    active === s.id ? "bg-zinc-800/80 text-zinc-100" : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
                  }`}
                >
                  <Icon className="w-4 h-4" /> {s.label}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="space-y-6 max-w-6xl pb-24">
        {section("account", <MyAccountPanel />)}
        {section(
          "appearance",
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <Field label="Theme">
                <Select value={draft.theme} onChange={(e) => set("theme", e.target.value as AppSettings["theme"])}>
                  <option>Dark</option>
                  <option>Light</option>
                  <option value="System">Follow the system</option>
                </Select>
              </Field>
              <Field label="Font">
                <Select value={draft.fontFamily} onChange={(e) => set("fontFamily", e.target.value as AppSettings["fontFamily"])}>
                  <option>System</option>
                  <option>Rounded</option>
                  <option>Serif</option>
                  <option>Mono</option>
                </Select>
              </Field>
              <Field label={`Text size (${Math.round(draft.textScale * 100)}%)`} hint="On top of the size that follows the window.">
                <input
                  type="range"
                  min={0.85}
                  max={1.3}
                  step={0.05}
                  value={draft.textScale}
                  onChange={(e) => set("textScale", Number(e.target.value))}
                  className="w-full h-9 accent-indigo-500"
                />
              </Field>
              <Field label="Date format" hint={`Today shows as ${formatDisplayDate(today, draft.dateFormat)}. Certificates use it too.`}>
                <Select value={draft.dateFormat} onChange={(e) => set("dateFormat", e.target.value as DateFormat)}>
                  {DATE_FORMATS.map((f) => (
                    <option key={f} value={f}>
                      {formatDisplayDate(today, f)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Opens on" hint="The tab you see when the app starts.">
                <Select value={draft.landingTab} onChange={(e) => set("landingTab", e.target.value as AppSettings["landingTab"])}>
                  {LANDING.map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <div className="space-y-1.5">
              <span className="block text-zinc-400">Accent colour</span>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(ACCENTS) as AppSettings["accent"][]).map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => set("accent", name)}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border cursor-pointer ${
                      draft.accent === name ? "border-zinc-300 text-zinc-100" : "border-zinc-800 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <span className="w-3.5 h-3.5 rounded-full" style={{ background: ACCENTS[name][5] }} />
                    {name}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Toggle checked={draft.boldText} onChange={(v) => set("boldText", v)} label="Bolder text" />
              <Toggle checked={draft.reduceMotion} onChange={(v) => set("reduceMotion", v)} label="Reduce motion" hint="Turns off sliding and fading animations." />
            </div>
          </>,
          { reset: true, note: "Changes preview right away. Save to keep them; leaving the page without saving puts the old look back." }
        )}

        {section(
          "company",
          <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_16rem] gap-5">
            <div className="space-y-4">
              <Field label="Company or lab name" hint="Printed at the top of certificates.">
                <TextInput value={draft.companyName} placeholder="Your company name" onChange={(e) => set("companyName", e.target.value)} />
              </Field>
              <Field label="Second line (optional)" hint="Address, phone or site, printed under the name.">
                <TextInput value={draft.companyAddress} placeholder="123 Main St, Anytown, ST 12345" onChange={(e) => set("companyAddress", e.target.value)} />
              </Field>
            </div>
            <div className="space-y-2">
              <span className="block text-zinc-400">Logo (optional)</span>
              <div className="h-24 rounded-lg border border-dashed border-zinc-700 bg-white/95 flex items-center justify-center overflow-hidden">
                {logoUrl ? <img src={logoUrl} alt="Company logo" className="max-h-20 max-w-full object-contain" /> : <span className="text-zinc-500">No logo</span>}
              </div>
              <div className="flex gap-2">
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                  <ImagePlus className="w-3.5 h-3.5" /> {logoUrl ? "Replace" : "Upload"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    className="hidden"
                    aria-label="Upload a logo"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) withToast(api.setCompanyLogo(f), "Logo saved").catch(() => {});
                    }}
                  />
                </label>
                {settings.companyLogoId && (
                  <button
                    type="button"
                    onClick={() => withToast(api.setCompanyLogo(null), "Logo removed").catch(() => {})}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-zinc-400 hover:text-rose-300 hover:bg-zinc-800 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Remove
                  </button>
                )}
              </div>
              <p className="text-zinc-500">PNG or JPEG, up to 2 MB. Saves straight away.</p>
            </div>
          </div>
        )}

        {section(
          "calibration",
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Toggle
                checked={draft.uncertaintyOn}
                onChange={(v) => set("uncertaintyOn", v)}
                label="Uncertainty"
                hint="CPU, MU and TUR during runs, and uncertainty on certificates. Off hides them; tables are kept. Turning it off also turns PoC off."
              />
              <Toggle
                checked={draft.pocOn}
                disabled={!draft.uncertaintyOn}
                onChange={(v) => set("pocOn", v)}
                label="Guardband flags (PoC)"
                hint={draft.uncertaintyOn ? "Probability of conformance with Warning and Needs review flags." : "Needs Uncertainty turned on."}
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {num("pocWarnLevel", "Warning below (%)", "Point is flagged; the record still passes.", !draft.pocOn || !draft.uncertaintyOn)}
              {num("pocReviewLevel", "Needs review below (%)", "The whole record is marked Needs review.", !draft.pocOn || !draft.uncertaintyOn)}
              {num("muK", "MU coverage factor k", "2 gives about 95% confidence.", !draft.uncertaintyOn)}
              {num("turMinimum", "TUR level (:1)", "TUR below this shows in amber. 0 = don't mark.", !draft.uncertaintyOn)}
              {num("idleAutosaveMinutes", "Autosave a run after idle (min)", "Saves the draft and closes its data-entry session.")}
              <Field label="Finalizing a calibration asks for" hint="Users without a password confirm instead.">
                <Select aria-label="Finalizing asks for" value={draft.finalizeCheck} onChange={(e) => set("finalizeCheck", e.target.value as AppSettings["finalizeCheck"])}>
                  <option value="password">The user's password</option>
                  <option value="confirm">A confirmation</option>
                </Select>
              </Field>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
              {num("sealedMaxAmount", "Sealed gauge time", "A gauge sealed after calibration comes due once it's been sealed this long. 0 = no limit.")}
              <Field label="Counted in">
                <Select aria-label="Sealed gauge time unit" value={draft.sealedMaxUnit} onChange={(e) => set("sealedMaxUnit", e.target.value as AppSettings["sealedMaxUnit"])}>
                  <option value="days">Days</option>
                  <option value="weeks">Weeks</option>
                  <option value="months">Months</option>
                  <option value="years">Years</option>
                </Select>
              </Field>
            </div>
          </>,
          { reset: true, note: "Records keep the settings in force when they were finalized, so changing these never rewrites old records." }
        )}

        {section(
          "reminders",
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {num("dueSoonDays", "\"Due soon\" window (days)", "Overview, the Assets list and the Calendar all use this.")}
              {num("reminderLeadDays", "Reminder lead time (days)", "When an item starts showing as coming due in the bell.")}
              {num("secondReminderDays", "Second reminder (days)", "A second nudge this close to due. 0 = none.")}
              {num("standardsLeadDays", "Lead time for standards (days)", "Standards are told about this far ahead instead, if longer. 0 = same as above.")}
              {num("outsideCalLeadDays", "Lead time for outside cal (days)", "Items sent out need shipping time. 0 = same as above.")}
              <Field label="Default due-date style" hint="Where a due date lands. Item types can override it.">
                <Select value={draft.defaultDueDateStyle} onChange={(e) => set("defaultDueDateStyle", e.target.value as DueDateStyle)}>
                  <option>Exact day</option>
                  <option>End of week</option>
                  <option>End of month</option>
                </Select>
              </Field>
              {num("accreditationWarnDays", "Accreditation expiry warning (days)", "Warns this long before a contractor's accreditation expires.")}
              {num("contractorReturnDays", "Expected time at a contractor (days)", "Used when a send-out has no return date of its own.")}
              {num("loanDays", "Default loan length (days)", "A check-out's return date starts this far ahead.")}
            </div>
            <Toggle checked={draft.startupSummary} onChange={(v) => set("startupSummary", v)} label="Startup summary" hint="When the app opens, show what's overdue and coming due." />
          </>,
          { reset: true }
        )}

        {section(
          "notifications",
          <>
            <div className="space-y-1.5">
              <span className="block text-zinc-400">Show in the bell</span>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5">
                {ALERT_KINDS.map(({ kind, hint }) => (
                  <Toggle
                    key={kind}
                    checked={!draft.alertKindsOff.includes(kind)}
                    onChange={(on) => set("alertKindsOff", on ? draft.alertKindsOff.filter((k) => k !== kind) : [...draft.alertKindsOff, kind])}
                    label={kind}
                    hint={hint}
                  />
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              <Toggle checked={draft.alertPopups} onChange={(v) => set("alertPopups", v)} label="Pop-up for new alerts" hint="A short note above the bell when a new alert appears." />
              {num("alertRecentDays", "Keep handled alerts (days)", "How long dismissed and handled alerts stay under Recent.")}
            </div>
          </>,
          { reset: true }
        )}

        {section(
          "calendar",
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {num("planWeeksAhead", "Plan ahead (weeks)", "\"Suggest a plan\" looks this far ahead.")}
              {num("dayLimitItems", "Most items on one day", "Plans and the day helper keep each day under this.")}
              {num("dayHours", "Bench hours per day", "Days are kept under this, using each sheet's time per unit. 0 = no time limit.")}
              {num("maxEarlyDays", "Earliest before due (days)", "Doing an item earlier than this shortens its interval.")}
            </div>
            <div className="space-y-1.5">
              <span className="block text-zinc-400">Work days</span>
              <div className="flex flex-wrap gap-2">
                {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                  const on = draft.workDays.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set("workDays", (on ? draft.workDays.filter((x) => x !== d) : [...draft.workDays, d]).sort())}
                      className={`w-14 py-1.5 rounded-lg border cursor-pointer ${on ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-200" : "border-zinc-800 text-zinc-500 hover:text-zinc-300"}`}
                    >
                      {DAY_NAMES[d]}
                    </button>
                  );
                })}
              </div>
              {errors.workDays && <p className="text-rose-400">{errors.workDays}</p>}
            </div>
            <div className="space-y-1.5">
              <span className="block text-zinc-400">Days off (holidays, shutdowns, time off). Plans skip them. You can also mark them from a day in the Calendar.</span>
              <div className="flex flex-wrap items-center gap-2">
                {draft.unavailableDays.map((d) => (
                  <span key={d} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-lg bg-zinc-800 text-zinc-200 font-mono">
                    {formatDisplayDate(d, draft.dateFormat)}
                    <button type="button" aria-label={`Remove ${d}`} onClick={() => set("unavailableDays", draft.unavailableDays.filter((x) => x !== d))} className="p-0.5 rounded text-zinc-400 hover:text-rose-300 cursor-pointer">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                <input type="date" value={newOff} onChange={(e) => setNewOff(e.target.value)} aria-label="Day off" className="h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100" />
                <button
                  type="button"
                  disabled={!newOff || draft.unavailableDays.includes(newOff)}
                  onClick={() => {
                    set("unavailableDays", [...draft.unavailableDays, newOff].sort());
                    setNewOff("");
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
                >
                  Add day off
                </button>
              </div>
            </div>
          </>,
          { reset: true }
        )}

        {section("overview", <OverviewSettings draft={draft} set={set} />, {
          reset: true,
          note: "Pick the Overview's boxes and their order, for everyone or for one role. A box needing a permission (purchasing, review…) only shows to roles that have it.",
        })}

        {section("email", <EmailSettings draft={merged} set={set} num={(k, label, hint) => num(k, label, hint)} />, { reset: true })}

        {section("labels", <LabelSettings draft={draft} set={set} />, { reset: true, note: "One design for every gauge label, set here for all users. Labels show what the gauge needs, not who calibrated it." })}

        {section(
          "purchasing",
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
            <Field label="Default payment terms" hint="New vendors start with these. Each vendor can have its own.">
              <Select aria-label="Default payment terms" value={draft.defaultPaymentTerms} onChange={(e) => set("defaultPaymentTerms", e.target.value as PaymentTerms)}>
                {PAYMENT_TERMS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </Field>
            {num("invoiceDueSoonDays", "Invoice due soon (days)", "Unpaid invoices due within this many days show as due soon and in the bell.")}
            {num("laborRatePerHour", `In-house labor rate (${draft.currencySymbol} per hour)`, "Bench time is costed at this rate in the in-house savings report. 0 leaves labor out.")}
            <Field label="Currency symbol" hint="Shown before amounts. Amounts are kept exact to the cent." error={errors.currencySymbol}>
              <TextInput aria-label="Currency symbol" maxLength={4} value={draft.currencySymbol} onChange={(e) => set("currencySymbol", e.target.value)} className="w-24 font-mono" />
            </Field>
          </div>,
          { reset: true }
        )}

        {section(
          "data",
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              <Field label="Backup folder" hint="Blank = the app's own data folder. Pick a network drive or USB drive to keep copies off this PC.">
                <div className="flex gap-2">
                  <TextInput aria-label="Backup folder" value={draft.backupFolder} placeholder="Default" onChange={(e) => set("backupFolder", e.target.value)} className="font-mono" />
                  {isDesktop && (
                    <button
                      type="button"
                      title="Pick a folder"
                      onClick={async () => {
                        const f = await pickBackupFolder();
                        if (f) set("backupFolder", f);
                      }}
                      className="px-2.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </Field>
              {num("backupEveryHours", "Back up automatically every (hours)", "Checked at start-up and every hour while the app is open. 0 = only when you back up by hand.")}
              {num("backupKeep", "Automatic backups to keep", "Older automatic ones are removed. Manual backups and the copy taken before a restore are always kept.")}
              {num(
                "retentionYears",
                "Keep history for (years)",
                "0 = forever. Otherwise, once a day, history older than this goes: retired assets untouched since, corrected or voided records, finished loans, removed files and old audit entries. Nothing in use is touched, and a backup is taken first."
              )}
              {settings.retentionYears > 0 && (
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    disabled={cleaning}
                    onClick={async () => {
                      if (!(await confirm({ title: `Remove history older than ${settings.retentionYears} year${settings.retentionYears === 1 ? "" : "s"} now?`, message: "A backup is taken first; what goes is still in that file. This can't be undone in the app.", confirmLabel: "Clean up", danger: true }))) return;
                      setCleaning(true);
                      try {
                        const r = await cleanUpHistory();
                        notify.success(r ? `Removed history before ${r.cutoff}: ${Object.entries(r.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ") || "nothing was old enough"}` : "Nothing to clean up");
                      } catch (e) {
                        notify.error(e);
                      } finally {
                        setCleaning(false);
                      }
                    }}
                    className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer disabled:opacity-40"
                  >
                    Clean up now
                  </button>
                  {settings.lastPurgeAt && <span className="text-zinc-500 pb-2">Last: {settings.lastPurgeAt.slice(0, 16)}</span>}
                </div>
              )}
            </div>
            {can(db, "settings") && <StoragePanel />}
            <DataBackupsPanel folderSetting={settings.backupFolder} />
          </div>,
          { reset: true, note: "Everything (records, audit trail and attached files) is in one database file; a backup is a full copy of it, taken while the app runs." }
        )}

        {section(
          "lists",
          <div className="space-y-8">
            <LocationsManager />
            <ListManager kind="departments" />
            <ListManager kind="people" />
            <ListManager kind="accreditations" />
            <div className="flex flex-wrap items-center gap-3">
              <h4 className="text-sm font-semibold text-zinc-200">Disciplines</h4>
              <span className="text-zinc-500">
                {db.taxonomy.filter((t) => t.active !== false).length} disciplines, {db.taxonomy.reduce((n, t) => n + t.subtypes.length, 0)} sub-disciplines, each with its own due-date style.
              </span>
              <span className="flex-1" />
              <button type="button" onClick={() => setTypesOpen(true)} className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">
                Edit disciplines
              </button>
            </div>
          </div>,
          { note: "These save as soon as you change them and are logged. Making an entry inactive hides it from pickers; anything already using it keeps it." }
        )}

        {section("users", <UsersRolesPanel />, {
          note: "Roles set what their users can change and which assets they see. Changes save at once and are logged.",
        })}

        {section("about", <AboutPanel />)}
      </div>

      {/* Save bar */}
      {(dirty || saved) && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 pl-4 pr-2 py-2 rounded-xl bg-zinc-900 border border-zinc-700 shadow-2xl shadow-black/40">
          <span className={errorCount ? "text-rose-300" : "text-zinc-300"}>
            {saved && !dirty
              ? "Settings saved"
              : errorCount
                ? `${errorCount} setting${errorCount === 1 ? " needs" : "s need"} fixing`
                : `${changedKeys.length} unsaved change${changedKeys.length === 1 ? "" : "s"}`}
          </span>
          {dirty && (
            <button type="button" onClick={discard} className="px-3 py-1.5 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
              Discard
            </button>
          )}
          <button
            type="button"
            disabled={!dirty || saving || errorCount > 0}
            onClick={save}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed text-white cursor-pointer"
          >
            {saved && !dirty ? <Check className="w-3.5 h-3.5" /> : null}
            {saved && !dirty ? "Saved" : saving ? "Saving…" : "Save settings"}
          </button>
        </div>
      )}

      {typesOpen && <TaxonomyModal onClose={() => setTypesOpen(false)} />}
    </div>
  );
}
