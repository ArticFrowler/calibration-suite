import { useEffect, useState } from "react";
import type { AppSettings } from "../../types/metrology";
import { Field, Select, TextInput, Toggle } from "../ui/Field";
import { secondary } from "../ui/buttons";
import { forgetMailPassword, hasMailPassword, setMailPassword, testMail } from "../../data/mail";
import { isDesktop } from "../../data/persist";
import { notify } from "../../utils/notify";
import { useBusy } from "../../hooks/useBusy";

type Set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => void;

/** Settings → Email: how due notices go out, and the mail server. */
export function EmailSettings({ draft, set, num }: { draft: AppSettings; set: Set; num: (k: "smtpPort" | "noticeDays", label: string, hint?: string) => React.ReactNode }) {
  const [pw, setPw] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, whileBusy] = useBusy();
  useEffect(() => {
    void hasMailPassword().then(setSaved);
  }, []);
  const smtp = draft.emailMode === "smtp";
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
        <Field label="Due notices go out" hint={smtp ? "Sent straight away through your company's mail server." : "Each opens as a draft in the user's own mail app to look over and send."}>
          <Select aria-label="Due notices go out" value={draft.emailMode} onChange={(e) => set("emailMode", e.target.value as AppSettings["emailMode"])}>
            <option value="draft">As drafts in the mail app</option>
            <option value="smtp">Through the mail server</option>
          </Select>
        </Field>
        {num("noticeDays", "List gauges due within (days)", "Plus everything overdue.")}
        <div className="pt-5">
          <Toggle checked={draft.noticeCcOwners} onChange={(v) => set("noticeCcOwners", v)} label="Copy each gauge's owner" hint="Owners with an email (Lists → People) are copied on their department's notice." />
        </div>
      </div>
      {smtp && (
        <div className="space-y-3 p-4 rounded-lg border border-zinc-800 bg-zinc-950/40">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-start">
            <Field label="Mail server" className="md:col-span-2" hint="Your IT department has this, e.g. smtp.office365.com or mail.company.local.">
              <TextInput aria-label="Mail server" value={draft.smtpHost} onChange={(e) => set("smtpHost", e.target.value.trim())} className="font-mono" placeholder="smtp.company.com" />
            </Field>
            {num("smtpPort", "Port", "587 with STARTTLS, 465 with TLS, 25 for an internal relay.")}
            <Field label="Security">
              <Select aria-label="Mail security" value={draft.smtpSecurity} onChange={(e) => set("smtpSecurity", e.target.value as AppSettings["smtpSecurity"])}>
                <option value="starttls">STARTTLS</option>
                <option value="tls">TLS</option>
                <option value="none">None (internal relay)</option>
              </Select>
            </Field>
            <Field label="Emails come from" className="md:col-span-2" hint='e.g. "Calibration Lab <calibration@company.com>"'>
              <TextInput aria-label="Emails come from" value={draft.smtpFrom} onChange={(e) => set("smtpFrom", e.target.value)} placeholder="calibration@company.com" />
            </Field>
            <Field label="Sign in as" className="md:col-span-2" hint="Blank when the server takes mail without signing in.">
              <TextInput aria-label="Mail user" value={draft.smtpUser} onChange={(e) => set("smtpUser", e.target.value.trim())} autoComplete="off" />
            </Field>
          </div>
          {draft.smtpUser && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Password" hint={saved ? "Saved in this PC's keyring. Type a new one to replace it." : "Kept in this PC's keyring, never in the database."}>
                <TextInput aria-label="Mail password" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" className="w-64" />
              </Field>
              <button
                type="button"
                disabled={!pw || busy || !isDesktop}
                onClick={() =>
                  whileBusy(async () => {
                    try {
                      await setMailPassword(pw);
                      setPw("");
                      setSaved(true);
                      notify.success("Password saved");
                    } catch (e) {
                      notify.error(e);
                    }
                  })
                }
                className={secondary}
              >
                Save password
              </button>
              {saved && (
                <button type="button" disabled={busy} onClick={() => whileBusy(async () => { await forgetMailPassword(); setSaved(false); })} className={secondary}>
                  Forget it
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            disabled={busy || !draft.smtpHost || !isDesktop}
            onClick={() =>
              whileBusy(async () => {
                try {
                  await testMail(draft, pw || undefined);
                  notify.success("The mail server answered and accepted the sign-in");
                } catch (e) {
                  notify.error(e);
                }
              })
            }
            className={secondary}
          >
            Test the mail server
          </button>
          {!isDesktop && <p className="text-amber-300">Sending works in the desktop app.</p>}
        </div>
      )}
      <p className="text-zinc-500">Each department's notice goes to its notice email, or its head's email when it has none (Lists → Departments and People). Send them from Overview → Email due notices.</p>
    </div>
  );
}
