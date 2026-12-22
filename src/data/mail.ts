/**
 * Due-notice emails: through the company's mail server (desktop app), or as drafts opened in the
 * user's own mail app. The mail server's password is kept like a connection's (keyring, ID "smtp").
 */
import { invoke } from "@tauri-apps/api/core";
import type { AppSettings } from "../types/metrology";
import { isDesktop } from "./persist";
import { mailtoFor, Notice } from "../utils/dueNotices";
import * as sync from "./sync";

const specOf = (s: AppSettings) => ({ host: s.smtpHost, port: s.smtpPort, security: s.smtpSecurity, user: s.smtpUser || null, from: s.smtpFrom });

export const SMTP_ID = "smtp";
export const setMailPassword = (pw: string) => sync.setPassword(SMTP_ID, pw);
export const hasMailPassword = () => sync.hasPassword(SMTP_ID);
export const forgetMailPassword = () => sync.forgetPassword(SMTP_ID);

/** Can this PC send through the mail server? */
export const canSend = (s: AppSettings) => isDesktop && s.emailMode === "smtp" && !!s.smtpHost.trim() && !!s.smtpFrom.trim();

export async function testMail(s: AppSettings, password?: string): Promise<void> {
  if (!isDesktop) throw new Error("Sending email works in the desktop app.");
  await invoke("mail_test", { spec: specOf(s), password: password || null });
}

export async function sendNotices(s: AppSettings, notices: Notice[]): Promise<{ sent: number; failed: string[] }> {
  if (!canSend(s)) throw new Error("Set up the mail server in Settings → Email first.");
  return invoke("mail_send", { spec: specOf(s), mails: notices.map((n) => ({ to: n.to, cc: n.cc, subject: n.subject, text: n.text, html: n.html })) });
}

/** Opens one notice as a draft in the user's mail app. */
export async function openDraft(n: Notice): Promise<void> {
  const url = mailtoFor(n);
  if (isDesktop) await invoke("open_mailto", { url });
  else window.location.href = url;
}
