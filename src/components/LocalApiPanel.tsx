import { useAllData } from "../data/hooks";
import { primary, secondary, quiet } from "./ui/buttons";
import { useEffect, useState } from "react";
import { Check, Copy, KeyRound, Loader2, Plus, Power, Trash2 } from "lucide-react";
import * as api from "../data/api";
import { isDesktop } from "../data/persist";
import { can, roleOf, scopeSummary } from "../data/permissions";
import { applyApiSettings, apiStatus, ApiStatus, forgetKeySecret, makeKeySecret } from "../data/restApi";
import { Field, Select, TextInput, Toggle } from "./ui/Field";
import { Modal } from "./ui/Modal";
import { useConfirm } from "./ui/Confirm";
import { notify, withToast } from "../utils/notify";



/**
 * Connections → Local API: turn the API on, set its port, and make keys for other programs. Each
 * key acts as one user, with that user's role.
 */
export function LocalApiPanel() {
  const db = useAllData();
  const confirm = useConfirm();
  const s = db.settings;
  const [port, setPort] = useState(String(s.apiPort));
  const [status, setStatus] = useState<ApiStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState(false);
  const [shown, setShown] = useState<{ key: string; name: string } | null>(null);
  const keys = db.apiKeys.filter((k) => k.active);
  const canUsers = can(db, "users");

  useEffect(() => {
    if (isDesktop) void apiStatus().then(setStatus);
  }, []);

  const apply = async (patch: Parameters<typeof api.saveApiSettings>[0]) => {
    setBusy(true);
    try {
      await withToast(api.saveApiSettings(patch), patch.apiEnabled === false ? "Local API turned off" : "Local API settings saved");
      if (isDesktop) setStatus(await applyApiSettings());
    } catch (e) {
      if (isDesktop) setStatus(await apiStatus());
      if (!(e instanceof api.DataError)) notify.error(e);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string, name: string) => {
    if (!(await confirm({ title: `Revoke the key "${name}"?`, message: "Programs using it stop working at once. This can't be undone; make a new key instead.", confirmLabel: "Revoke", danger: true }))) return;
    await withToast(api.revokeApiKey(id, isDesktop ? forgetKeySecret : async () => {}), "Key revoked").catch(() => {});
  };

  const base = status?.url ?? `http://127.0.0.1:${s.apiPort}/api/v1`;

  return (
    <div className="space-y-5">
      <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold text-zinc-100">Local API</h3>
          <span className={`inline-flex items-center gap-1.5 ${status?.running ? "text-emerald-300" : "text-zinc-500"}`}>
            <span className={`w-2 h-2 rounded-full ${status?.running ? "bg-emerald-400" : "bg-zinc-600"}`} />
            {status?.running ? `Running at ${base}` : s.apiEnabled ? "On, not running" : "Off"}
          </span>
          <span className="flex-1" />
          <button type="button" disabled={busy || !isDesktop} onClick={() => void apply({ apiEnabled: !s.apiEnabled })} className={s.apiEnabled ? secondary : primary}>
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Power className="w-3.5 h-3.5" />} {s.apiEnabled ? "Turn off" : "Turn on"}
          </button>
        </div>
        {status?.error && <p className="text-rose-300">{status.error}</p>}
        <p className="text-zinc-400">
          Lets other programs (a company system, a script, a shop-floor screen) read and change data here over HTTP with a key. A key acts as one user: it sees only what that user's role sees and changes only what it may, and every change is in the audit
          trail under that user. It answers while this app is open.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <Field label="Port" hint="1024 to 65535">
            <div className="flex gap-2">
              <TextInput aria-label="API port" inputMode="numeric" className="font-mono" value={port} onChange={(e) => setPort(e.target.value)} />
              <button type="button" disabled={busy || port === String(s.apiPort)} onClick={() => void apply({ apiPort: Number(port) })} className={secondary}>
                Save
              </button>
            </div>
          </Field>
          <div className="md:col-span-2 pb-1">
            <Toggle
              checked={s.apiLan}
              disabled={busy}
              onChange={(v) => void apply({ apiLan: v })}
              label="Let other computers on the network reach it"
              hint="Off: only programs on this PC. On: keys travel unencrypted (plain HTTP), so only use it on a network you trust, and allow the port in this PC's firewall."
            />
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <h4 className="text-sm font-semibold text-zinc-200">Keys</h4>
          <span className="text-zinc-500">Shown once when made; only a scrambled copy is kept.</span>
          <span className="flex-1" />
          <button type="button" disabled={!isDesktop} onClick={() => setNewKey(true)} className={secondary}>
            <Plus className="w-3.5 h-3.5" /> New key
          </button>
        </div>
        <div className="rounded-xl border border-zinc-800 divide-y divide-zinc-800/70 overflow-hidden">
          {keys.length === 0 && <p className="px-4 py-3 text-zinc-500">No keys yet.</p>}
          {keys.map((k) => {
            const u = db.users.find((x) => x.id === k.userId);
            return (
              <div key={k.id} className="px-4 py-2 grid grid-cols-[1.2fr_1.5fr_0.8fr_1fr_2rem] gap-3 items-center">
                <span className="text-zinc-100 truncate">{k.name}</span>
                <span className="text-zinc-400 truncate">
                  Acts as {u?.name ?? k.userId} · {roleOf(db, k.userId).name} · {scopeSummary(db, k.userId)}
                </span>
                <span className="font-mono text-zinc-500">{k.prefix}…</span>
                <span className="text-zinc-500">{k.lastUsedAt ? `Used ${k.lastUsedAt.slice(0, 16)}` : "Not used yet"}</span>
                <button type="button" aria-label={`Revoke ${k.name}`} title="Revoke" onClick={() => void revoke(k.id, k.name)} className="p-1.5 rounded text-zinc-500 hover:text-rose-300 hover:bg-zinc-800 cursor-pointer">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <details className="p-4 rounded-xl border border-zinc-800 bg-zinc-900/40">
        <summary className="cursor-pointer text-zinc-200 font-medium">What it answers</summary>
        <div className="mt-3 space-y-2 text-zinc-400">
          <p>
            Send the key as <code className="text-zinc-200">Authorization: Bearer &lt;key&gt;</code> (or <code className="text-zinc-200">X-API-Key</code>). JSON in and out.
          </p>
          <table className="w-full font-mono">
            <tbody className="divide-y divide-zinc-800/60">
              {[
                ["GET", "/", "Who the key acts as and what it may change"],
                ["GET", "/assets", "?status=Overdue,Due Soon&department=…&search=…&limit=&offset="],
                ["GET", "/assets/{id}", "One asset with its latest calibration"],
                ["POST", "/assets", "Add one or a list, with the import's fields (GET /fields)"],
                ["PATCH", "/assets/{id}", "Change description, model, serial, department, owner, location, intervalMonths…"],
                ["GET", "/assets/{id}/records", "Its calibrations"],
                ["POST", "/assets/{id}/notes", '{ "text": "…" }'],
                ["POST", "/assets/{id}/checkout", '{ "person": "…", "dueBack": "2027-01-15" }'],
                ["POST", "/assets/{id}/checkin", '{ "damaged": false, "note": "…" }'],
                ["GET", "/checkouts", "What's lent out now"],
                ["GET", "/records", "?assetId=…&since=2026-01-01&limit="],
                ["GET", "/alerts", "What needs attention"],
                ["GET", "/departments  /people  /locations  /types", "The lists"],
              ].map(([m, p, d]) => (
                <tr key={m + p}>
                  <td className="py-1 pr-3 text-indigo-300">{m}</td>
                  <td className="py-1 pr-3 text-zinc-200">{p}</td>
                  <td className="py-1 font-sans">{d}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>Example:</p>
          <pre className="p-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-300 whitespace-pre-wrap">{`curl -H "Authorization: Bearer cs_…" "${base.replace("<this PC's address>", "127.0.0.1")}/assets?status=Overdue"`}</pre>
        </div>
      </details>

      {newKey && <NewKeyModal canUsers={canUsers} onClose={() => setNewKey(false)} onMade={(key, name) => setShown({ key, name })} />}
      {shown && <ShowKeyModal secret={shown.key} name={shown.name} onClose={() => setShown(null)} />}
    </div>
  );
}

function NewKeyModal({ canUsers, onClose, onMade }: { canUsers: boolean; onClose: () => void; onMade: (key: string, name: string) => void }) {
  const db = useAllData();
  const [name, setName] = useState("");
  const [userId, setUserId] = useState(db.currentUserId);
  const [busy, setBusy] = useState(false);
  const users = canUsers ? db.users.filter((u) => u.active) : db.users.filter((u) => u.id === db.currentUserId);
  const make = async () => {
    setBusy(true);
    try {
      const { key, record } = await withToast(api.createApiKey(name, userId, makeKeySecret), "Key made");
      onClose();
      onMade(key, record.name);
    } catch {
      /* shown */
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onRequestClose={onClose} size="sm" labelledBy="newkey-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="newkey-title" className="text-sm font-semibold text-zinc-100">
          New API key
        </h2>
        <Field label="What it's for" required>
          <TextInput aria-label="Key name" placeholder="e.g. ERP nightly sync" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Acts as" hint="The key sees and changes only what this user's role allows. A user made just for the program, with a narrow role, is safest.">
          <Select aria-label="Acts as" value={userId} onChange={(e) => setUserId(e.target.value)}>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} · {roleOf(db, u.id).name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={() => void make()} className={primary}>
            <KeyRound className="w-3.5 h-3.5" /> Make the key
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** The new key, shown this once. */
function ShowKeyModal({ secret, name, onClose }: { secret: string; name: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      notify.error("Couldn't copy: select the key and copy it.");
    }
  };
  return (
    <Modal open onRequestClose={onClose} size="md" labelledBy="showkey-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="showkey-title" className="text-sm font-semibold text-zinc-100">
          Key for {name}
        </h2>
        <p className="text-amber-300/90">Copy it now: it's never shown again. If it's lost, revoke it and make a new one.</p>
        <div className="flex gap-2">
          <input readOnly aria-label="API key" value={secret} onFocus={(e) => e.target.select()} className="flex-1 h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-700 font-mono text-zinc-100 select-all" />
          <button type="button" onClick={() => void copy()} className={secondary}>
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className={primary}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
