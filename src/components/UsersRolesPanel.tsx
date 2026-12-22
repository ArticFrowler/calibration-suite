import { iconBtn, primary, quiet, secondary } from "./ui/buttons";
import { useBusy } from "../hooks/useBusy";
import { useMemo, useState, useSyncExternalStore } from "react";
import { Archive, KeyRound, Pencil, Plus, RotateCcw, ShieldCheck } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Field, Select, TextArea, TextInput, Toggle } from "./ui/Field";
import * as api from "../data/api";
import { useDb, useAllData } from "../data/hooks";
import { passwordProblem, passwordUsers, subscribePasswords } from "../data/auth";
import { PERMISSIONS, SCOPES, roleOf, scopeSummary } from "../data/permissions";
import type { DataScope, Permission, Role, User } from "../types/metrology";
import { withToast } from "../utils/notify";


const usePasswordUsers = () => useSyncExternalStore(subscribePasswords, passwordUsers, passwordUsers);

/**
 * Settings → Users and roles. Users (who they are, their role, the gauges they own, their
 * department, their password) and roles (what each can change and which assets it sees).
 */
export function UsersRolesPanel() {
  const db = useAllData();
  const withPw = usePasswordUsers();
  const [showInactive, setShowInactive] = useState(false);
  const [editUser, setEditUser] = useState<User | "new" | null>(null);
  const [pwUser, setPwUser] = useState<User | null>(null);
  const [editRole, setEditRole] = useState<Role | "new" | null>(null);

  const users = db.users.filter((u) => showInactive || u.active);
  const noPw = db.users.filter((u) => u.active && !withPw.has(u.id));
  const roleName = (id: string) => db.roles.find((r) => r.id === id)?.name ?? "—";
  const deptOf = (u: User) => db.departments.find((d) => d.id === (u.departmentId || db.people.find((p) => p.id === u.personId)?.departmentId))?.name;

  return (
    <div className="space-y-8">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <h4 className="text-sm font-semibold text-zinc-200">Users</h4>
          <span className="text-zinc-500">Each user signs in as themselves; every change records who made it.</span>
          <span className="flex-1" />
          {db.users.some((u) => !u.active) && <Toggle checked={showInactive} onChange={setShowInactive} label="Show inactive" />}
          <button type="button" onClick={() => setEditUser("new")} className={secondary}>
            <Plus className="w-3.5 h-3.5" /> Add user
          </button>
        </div>
        {noPw.length > 0 && withPw.size > 0 && (
          <p className="text-amber-300/90">
            {noPw.length === 1 ? `${noPw[0].name} has` : `${noPw.length} users have`} no password, so anyone at this PC can sign in as {noPw.length === 1 ? "them" : "those users"}.
          </p>
        )}
        {withPw.size === 0 && <p className="text-zinc-500">No one has a password yet, so the app opens without signing in. Set a password for each user to require sign-in.</p>}
        <div className="rounded-xl border border-zinc-800 divide-y divide-zinc-800/70 overflow-hidden">
          <div className="px-4 py-1.5 grid gap-3 text-zinc-500 bg-zinc-900/60 grid-cols-[1.3fr_1.2fr_1fr_1.3fr_0.7fr_5.5rem]">
            <span>Name</span>
            <span>Role</span>
            <span>Department</span>
            <span>Sees</span>
            <span>Password</span>
            <span />
          </div>
          {users.map((u) => (
            <div key={u.id} className={`px-4 py-2 grid gap-3 items-center grid-cols-[1.3fr_1.2fr_1fr_1.3fr_0.7fr_5.5rem] ${u.active ? "" : "opacity-50"}`}>
              <span className="text-zinc-100 truncate">
                {u.name}
                {u.id === db.currentUserId && <span className="ml-2 text-indigo-300">(you)</span>}
                {!u.active && <span className="ml-2 text-zinc-500">(inactive)</span>}
              </span>
              <span className="text-zinc-300 truncate">{roleName(u.roleId)}</span>
              <span className="text-zinc-400 truncate">{deptOf(u) ?? "—"}</span>
              <span className="text-zinc-400 truncate">{scopeSummary(db, u.id)}</span>
              <span className={withPw.has(u.id) ? "text-emerald-300" : "text-zinc-500"}>{withPw.has(u.id) ? "Set" : "None"}</span>
              <span className="flex items-center justify-end gap-0.5">
                {u.active && (
                  <>
                    <button type="button" aria-label={`Edit user ${u.name}`} title="Edit" onClick={() => setEditUser(u)} className={iconBtn}>
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button type="button" aria-label={`Password for ${u.name}`} title="Set or remove the password" onClick={() => setPwUser(u)} className={iconBtn}>
                      <KeyRound className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  aria-label={`${u.active ? "Make inactive" : "Make active"}: ${u.name}`}
                  title={u.active ? "Make inactive (can't sign in; their history stays)" : "Make active again"}
                  onClick={() => withToast(api.setUserActive(u.id, !u.active), `${u.name} ${u.active ? "made inactive" : "is active again"}`).catch(() => {})}
                  className={iconBtn}
                >
                  {u.active ? <Archive className="w-3.5 h-3.5" /> : <RotateCcw className="w-3.5 h-3.5" />}
                </button>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <h4 className="text-sm font-semibold text-zinc-200">Roles</h4>
          <span className="text-zinc-500">What each level of access can change, and which assets its users see.</span>
          <span className="flex-1" />
          <button type="button" onClick={() => setEditRole("new")} className={secondary}>
            <Plus className="w-3.5 h-3.5" /> Add role
          </button>
        </div>
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          {db.roles.map((r) => {
            const count = db.users.filter((u) => u.active && u.roleId === r.id).length;
            return (
              <div key={r.id} className={`p-4 rounded-xl border border-zinc-800 bg-zinc-950/30 space-y-2 ${r.active ? "" : "opacity-50"}`}>
                <div className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-indigo-400 mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-zinc-100 font-medium">
                      {r.name}
                      {!r.active && <span className="ml-2 text-zinc-500 font-normal">(inactive)</span>}
                    </div>
                    {r.description && <div className="text-zinc-500">{r.description}</div>}
                  </div>
                  <span className="text-zinc-500 shrink-0">
                    {count} user{count === 1 ? "" : "s"}
                  </span>
                  {r.active && (
                    <button type="button" aria-label={`Edit role ${r.name}`} title="Edit" onClick={() => setEditRole(r)} className={iconBtn}>
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`${r.active ? "Make inactive" : "Make active"}: role ${r.name}`}
                    title={r.active ? "Make inactive (only when no active user has it)" : "Make active again"}
                    onClick={() => withToast(api.setRoleActive(r.id, !r.active), `${r.name} ${r.active ? "made inactive" : "is active again"}`).catch(() => {})}
                    className={iconBtn}
                  >
                    {r.active ? <Archive className="w-3.5 h-3.5" /> : <RotateCcw className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <div className="text-zinc-400">
                  <span className="text-zinc-500">Sees: </span>
                  {SCOPES.find((s) => s.id === r.scope)?.label}
                </div>
                <div className="flex flex-wrap gap-1">
                  {r.permissions.length === 0 && <span className="text-zinc-500">View only</span>}
                  {PERMISSIONS.filter((p) => r.permissions.includes(p.id)).map((p) => (
                    <span key={p.id} className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                      {p.label}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {editUser && <UserEditor user={editUser === "new" ? null : editUser} onClose={() => setEditUser(null)} />}
      {pwUser && <PasswordModal user={pwUser} onClose={() => setPwUser(null)} />}
      {editRole && <RoleEditor role={editRole === "new" ? null : editRole} onClose={() => setEditRole(null)} />}
    </div>
  );
}

function UserEditor({ user, onClose }: { user: User | null; onClose: () => void }) {
  const db = useAllData();
  const [name, setName] = useState(user?.name ?? "");
  const [roleId, setRoleId] = useState(user?.roleId ?? db.roles.find((r) => r.active && r.permissions.length === 0)?.id ?? db.roles[0]?.id ?? "");
  const [personId, setPersonId] = useState(user?.personId ?? "");
  const [departmentId, setDepartmentId] = useState(user?.departmentId ?? "");
  const [saving, whileBusy] = useBusy();
  const role = db.roles.find((r) => r.id === roleId);
  const personDept = db.departments.find((d) => d.id === db.people.find((p) => p.id === personId)?.departmentId);
  const warn =
    role?.scope === "mine" && !personId
      ? "This role only sees assets assigned to the user: link them to the person who owns those gauges, or they'll see none."
      : role?.scope === "department" && !departmentId && !personDept
        ? "This role only sees its department's assets: pick a department (or link a person in one), or they'll see none."
        : null;

  const save = () =>
    whileBusy(async () => {
      await withToast(api.saveUser(user?.id ?? null, { name, roleId, personId, departmentId }), user ? "User saved" : `${name.trim()} added`);
      onClose();
    });

  return (
    <Modal open onRequestClose={onClose} size="md" labelledBy="user-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="user-title" className="text-sm font-semibold text-zinc-100">
          {user ? `Edit ${user.name}` : "New user"}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Name" required>
            <TextInput aria-label="User name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Role" hint={role?.description}>
            <Select aria-label="Role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
              {db.roles
                .filter((r) => r.active || r.id === roleId)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Owns gauges as" hint="The person on the asset's Owner field. Used by roles that only see their own assets.">
            <Select aria-label="Owns gauges as" value={personId} onChange={(e) => setPersonId(e.target.value)}>
              <option value="">No one</option>
              {db.people
                .filter((p) => p.active || p.id === personId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Department" hint={personDept ? `Blank = ${personDept.name} (their person's).` : "Used by roles that only see their department's assets."}>
            <Select aria-label="Department" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">{personDept ? `Same as their person (${personDept.name})` : "None"}</option>
              {db.departments
                .filter((d) => d.active || d.id === departmentId)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        {warn && <p className="text-amber-300/90">{warn}</p>}
        {!user && <p className="text-zinc-500">Set their password after adding them (the key button on their row).</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={saving} onClick={save} className={primary}>
            {user ? "Save" : "Add user"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Sets, changes or removes a password. For your own, used from "Your account" too. */
export function PasswordModal({ user, onClose }: { user: User; onClose: () => void }) {
  const withPw = usePasswordUsers();
  const has = withPw.has(user.id);
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [saving, whileBusy] = useBusy();
  const problem = pw ? passwordProblem(pw) : null;
  const mismatch = again && pw !== again ? "The two don't match." : null;

  const run = (value: string | null) =>
    whileBusy(async () => {
      await withToast(api.setUserPassword(user.id, value), value === null ? "Password removed" : "Password saved");
      onClose();
    });

  return (
    <Modal open onRequestClose={onClose} size="sm" labelledBy="pw-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="pw-title" className="text-sm font-semibold text-zinc-100">
          {has ? "Change" : "Set"} password: {user.name}
        </h2>
        <Field label="New password" error={problem ?? undefined} hint="At least 8 characters.">
          <TextInput aria-label="New password" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </Field>
        <Field label="Type it again" error={mismatch ?? undefined}>
          <TextInput aria-label="Type it again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
        </Field>
        <p className="text-zinc-500">Only a scrambled (hashed) copy is kept. If it's forgotten, someone with the Users and roles permission sets a new one.</p>
        <div className="flex items-center gap-2">
          {has && (
            <button type="button" disabled={saving} onClick={() => run(null)} className="px-3 py-1.5 rounded-lg text-rose-300 hover:bg-rose-500/10 cursor-pointer">
              Remove password
            </button>
          )}
          <span className="flex-1" />
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || !pw || !!problem || pw !== again}
            onClick={() => run(pw)}
            className={primary}
          >
            Save password
          </button>
        </div>
      </div>
    </Modal>
  );
}

function RoleEditor({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [perms, setPerms] = useState<Permission[]>(role?.permissions ?? []);
  const [scope, setScope] = useState<DataScope>(role?.scope ?? "all");
  const [saving, whileBusy] = useBusy();
  const toggle = (p: Permission, on: boolean) => setPerms((cur) => (on ? [...cur, p] : cur.filter((x) => x !== p)));

  const save = () =>
    whileBusy(async () => {
      await withToast(api.saveRole(role?.id ?? null, { name, description, permissions: perms, scope }), role ? "Role saved" : `${name.trim()} added`);
      onClose();
    });

  return (
    <Modal open onRequestClose={onClose} size="lg" labelledBy="role-title">
      <div className="p-5 space-y-4 text-xs">
        <h2 id="role-title" className="text-sm font-semibold text-zinc-100">
          {role ? `Edit role ${role.name}` : "New role"}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Name" required>
            <TextInput aria-label="Role name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Description">
            <TextArea aria-label="Role description" rows={1} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
        </div>
        <div className="space-y-2">
          <div className="text-zinc-300 font-medium">Which assets its users see</div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            {SCOPES.map((s) => (
              <label key={s.id} className={`p-3 rounded-lg border cursor-pointer ${scope === s.id ? "border-indigo-500/70 bg-indigo-500/10" : "border-zinc-800 hover:border-zinc-700"}`}>
                <input type="radio" name="scope" className="mr-2 accent-indigo-500" checked={scope === s.id} onChange={() => setScope(s.id)} />
                <span className="text-zinc-100">{s.label}</span>
                <span className="block text-zinc-500 mt-1">{s.help}</span>
              </label>
            ))}
          </div>
          <p className="text-zinc-500">Records, send-outs, work orders, notes and history follow the assets: a scoped user only sees those for assets they can see. Purchasing is hidden from scoped users.</p>
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <span className="text-zinc-300 font-medium">What it can change</span>
            <span className="flex-1" />
            <button type="button" onClick={() => setPerms(PERMISSIONS.map((p) => p.id))} className="text-indigo-300 hover:text-indigo-200 cursor-pointer">
              All
            </button>
            <button type="button" onClick={() => setPerms([])} className="text-indigo-300 hover:text-indigo-200 cursor-pointer">
              None (view only)
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-2">
            {PERMISSIONS.map((p) => (
              <label key={p.id} className="flex items-start gap-2 cursor-pointer">
                <input type="checkbox" aria-label={p.label} className="mt-0.5 accent-indigo-500" checked={perms.includes(p.id)} onChange={(e) => toggle(p.id, e.target.checked)} />
                <span>
                  <span className="text-zinc-100">{p.label}</span>
                  <span className="block text-zinc-500">{p.help}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quiet}>
            Cancel
          </button>
          <button type="button" disabled={saving} onClick={save} className={primary}>
            {role ? "Save role" : "Add role"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Settings → Your account: who you are, what you can do, your password. Everyone sees this. */
export function MyAccountPanel() {
  const db = useDb();
  const full = useAllData();
  const withPw = usePasswordUsers();
  const me = full.users.find((u) => u.id === full.currentUserId);
  const role = roleOf(full, full.currentUserId);
  const [pwOpen, setPwOpen] = useState(false);
  const perms = useMemo(() => PERMISSIONS.filter((p) => role.permissions.includes(p.id)), [role]);
  if (!me) return null;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <div className="text-zinc-500">Signed in as</div>
          <div className="text-zinc-100 text-sm">{me.name}</div>
        </div>
        <div>
          <div className="text-zinc-500">Role</div>
          <div className="text-zinc-100 text-sm">{role.name}</div>
        </div>
        <div>
          <div className="text-zinc-500">Sees</div>
          <div className="text-zinc-100 text-sm">
            {scopeSummary(full)} ({db.assets.length} asset{db.assets.length === 1 ? "" : "s"})
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        <span className="text-zinc-500 mr-1">Can change:</span>
        {perms.length === 0 && <span className="text-zinc-400">Nothing (view only)</span>}
        {perms.map((p) => (
          <span key={p.id} className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
            {p.label}
          </span>
        ))}
      </div>
      <button type="button" onClick={() => setPwOpen(true)} className={secondary}>
        <KeyRound className="w-3.5 h-3.5" /> {withPw.has(me.id) ? "Change my password" : "Set a password"}
      </button>
      {pwOpen && <PasswordModal user={me} onClose={() => setPwOpen(false)} />}
    </div>
  );
}
