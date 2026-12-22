import { useAllData } from "../data/hooks";
import { useMemo, useState, useSyncExternalStore } from "react";
import { KeyRound, Loader2, LockKeyhole, UserRound } from "lucide-react";
import * as api from "../data/api";
import { passwordUsers, subscribePasswords } from "../data/auth";
import { roleOf } from "../data/permissions";
import { TitleStrip } from "./FirstRun";

/**
 * Pick who you are and, if that user has a password, type it. Shown at start-up when any user has
 * a password, and from "Switch user" in the sidebar (then it can be cancelled).
 */
export function SignIn({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const db = useAllData();
  const withPw = useSyncExternalStore(subscribePasswords, passwordUsers, passwordUsers);
  const users = useMemo(() => db.users.filter((u) => u.active && roleOf(db, u.id).active), [db]);
  const [userId, setUserId] = useState(() => (users.some((u) => u.id === db.currentUserId) ? db.currentUserId : users[0]?.id ?? ""));
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsPw = withPw.has(userId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.setCurrentUser(userId, needsPw ? password : undefined);
      setPassword("");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`${onCancel ? "fixed inset-0 z-[60] bg-zinc-950/95" : "min-h-screen bg-zinc-950"} flex items-center justify-center text-zinc-100 p-8 text-sm`}>
      {!onCancel && <TitleStrip />}
      <form onSubmit={submit} className="w-full max-w-sm space-y-5 p-6 rounded-2xl bg-zinc-900/70 border border-zinc-800">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-lg font-semibold">
            <LockKeyhole className="w-5 h-5 text-indigo-400" /> Sign in
          </h1>
          <p className="text-zinc-400">Calibration Suite</p>
        </div>
        <label className="block space-y-1.5">
          <span className="text-zinc-400 text-xs">User</span>
          <div className="relative">
            <UserRound className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
            <select
              aria-label="User"
              value={userId}
              onChange={(e) => {
                setUserId(e.target.value);
                setError(null);
                setPassword("");
              }}
              className="w-full h-10 pl-9 pr-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} · {roleOf(db, u.id).name}
                </option>
              ))}
            </select>
          </div>
        </label>
        {needsPw ? (
          <label className="block space-y-1.5">
            <span className="text-zinc-400 text-xs">Password</span>
            <div className="relative">
              <KeyRound className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                aria-label="Password"
                type="password"
                autoFocus
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full h-10 pl-9 pr-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
              />
            </div>
          </label>
        ) : (
          <p className="text-xs text-amber-300/80">This user has no password, so anyone can sign in as them. Whoever manages users can set one in Settings → Users and roles.</p>
        )}
        {error && <p className="text-rose-300" role="alert">{error}</p>}
        <div className="flex gap-2">
          {onCancel && (
            <button type="button" onClick={onCancel} className="flex-1 h-10 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
              Cancel
            </button>
          )}
          <button
            type="submit"
            disabled={busy || !userId || (needsPw && !password)}
            className="flex-1 h-10 inline-flex items-center justify-center gap-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white cursor-pointer"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Sign in
          </button>
        </div>
      </form>
    </div>
  );
}
