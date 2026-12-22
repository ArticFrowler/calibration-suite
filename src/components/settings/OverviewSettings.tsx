import { ArrowDown, ArrowUp } from "lucide-react";
import type { AppSettings } from "../../types/metrology";
import { Field, Select } from "../ui/Field";
import { iconBtn } from "../ui/buttons";
import { OVERVIEW_BOXES } from "../../utils/overviewBoxes";
import { PERMISSIONS } from "../../data/permissions";
import { useDb } from "../../data/hooks";
import { useState } from "react";

type Set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => void;
const ALL = OVERVIEW_BOXES.map((b) => b.id);

/**
 * Settings → Overview: which boxes the Overview shows, for everyone or for one role. A box that
 * needs a permission (purchasing, review…) only shows to roles that have it, whatever is picked.
 */
export function OverviewSettings({ draft, set }: { draft: AppSettings; set: Set }) {
  const db = useDb();
  const [who, setWho] = useState(""); // "" = everyone, else a role ID
  const roles = db.roles.filter((r) => r.active);
  const own = who ? draft.overviewByRole[who] : undefined;
  const list = own ?? draft.overviewBoxes ?? ALL;
  const put = (next: string[]) => {
    if (who) set("overviewByRole", { ...draft.overviewByRole, [who]: next });
    else set("overviewBoxes", next);
  };
  const role = roles.find((r) => r.id === who);
  const move = (i: number, d: -1 | 1) => {
    const next = [...list];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    put(next);
  };
  const needsText = (needs?: string[]) => (needs ? `Needs ${needs.map((n) => PERMISSIONS.find((p) => p.id === n)?.label.toLowerCase() ?? n).join(" or ")}` : "");
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Boxes for">
          <Select aria-label="Overview boxes for" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Everyone (roles without their own)</option>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {draft.overviewByRole[r.id] ? " (own set)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        {who && (
          <button
            type="button"
            onClick={() => {
              if (own) {
                const { [who]: _drop, ...rest } = draft.overviewByRole;
                void _drop;
                set("overviewByRole", rest);
              } else put([...list]);
            }}
            className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
          >
            {own ? "Use the everyone set" : `Give ${role?.name ?? "this role"} its own set`}
          </button>
        )}
      </div>
      {who && !own ? (
        <p className="text-zinc-500">{role?.name} sees the everyone set (less any box its permissions don't allow).</p>
      ) : (
        <div className="rounded-lg border border-zinc-800 divide-y divide-zinc-800/70 max-w-xl">
          {list.map((id, i) => {
            const b = OVERVIEW_BOXES.find((x) => x.id === id);
            if (!b) return null;
            const blocked = role && b.needs && !b.needs.some((p) => role.permissions.includes(p));
            return (
              <div key={id} className="flex items-center gap-2 px-3 py-1.5">
                <input type="checkbox" checked onChange={() => put(list.filter((x) => x !== id))} aria-label={`Show ${b.label}`} className="accent-indigo-500" />
                <span className={`flex-1 ${blocked ? "text-zinc-500 line-through" : "text-zinc-200"}`} title={blocked ? `${role?.name} can't see this: ${needsText(b.needs)}` : needsText(b.needs)}>
                  {b.label}
                  {b.needs && <span className="ml-2 text-zinc-500">{needsText(b.needs)}</span>}
                </span>
                <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className={`${iconBtn} disabled:opacity-30`}>
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button type="button" aria-label="Move down" disabled={i === list.length - 1} onClick={() => move(i, 1)} className={`${iconBtn} disabled:opacity-30`}>
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
          {OVERVIEW_BOXES.filter((b) => !list.includes(b.id)).map((b) => (
            <label key={b.id} className="flex items-center gap-2 px-3 py-1.5 text-zinc-500 cursor-pointer">
              <input type="checkbox" checked={false} onChange={() => put([...list, b.id])} className="accent-indigo-500" />
              {b.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
