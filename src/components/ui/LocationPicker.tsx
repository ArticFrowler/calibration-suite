import { useState } from "react";
import { Check, CornerDownRight, Plus, X } from "lucide-react";
import * as api from "../../data/api";
import { useDb } from "../../data/hooks";
import { locationLabel, locationTree } from "../../data/views";

/**
 * Picks where an asset lives from the location tree (Main Lab → Bay A → Shelf 02).
 * "+ Add" makes a new location at the top or a sub-location inside any existing one, as many
 * levels deep as needed. The full path, as printed, shows under the picker.
 */
export function LocationPicker({ value, onChange, disabled }: { value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const db = useDb();
  const tree = locationTree(db.locations).concat(
    // Keep showing a retired location the asset already uses.
    value && !db.locations.find((l) => l.id === value)?.active
      ? locationTree(db.locations, true).filter((x) => x.loc.id === value)
      : []
  );
  const [adding, setAdding] = useState(false);
  const [parentId, setParentId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const field =
    "w-full h-9 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500 disabled:opacity-50";

  const startAdding = () => {
    // Most often you're adding a shelf or drawer inside the place already picked.
    setParentId(value);
    setName("");
    setError(null);
    setAdding(true);
  };
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const id = await api.addLocation(name, parentId || undefined);
      onChange(id);
      setAdding(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const path = locationLabel(db.locations, value);

  if (adding) {
    return (
      <div className="space-y-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/5 p-2">
        <select value={parentId} onChange={(e) => setParentId(e.target.value)} className={`${field} px-2.5`} aria-label="Inside">
          <option value="">New top-level location (site or building)</option>
          {locationTree(db.locations).map(({ loc, label }) => (
            <option key={loc.id} value={loc.id}>
              Inside {label}
            </option>
          ))}
        </select>
        <div className="flex gap-1.5">
          <input
            autoFocus
            value={name}
            placeholder={parentId ? "Sub-location, e.g. Shelf 03 or Drawer 2" : "e.g. Main Lab or Building 2"}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void save();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setAdding(false);
              }
            }}
            className={`${field} px-2.5`}
          />
          <button type="button" title="Add" disabled={!name.trim() || busy} onClick={() => void save()} className="shrink-0 h-9 w-9 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center cursor-pointer">
            <Check className="w-4 h-4" />
          </button>
          <button type="button" title="Cancel" onClick={() => setAdding(false)} className="shrink-0 h-9 w-9 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 flex items-center justify-center cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        {name.trim() && (
          <p className="text-[0.75rem] text-zinc-400">
            Will show as <span className="text-zinc-200">{[locationLabel(db.locations, parentId), name.trim()].filter(Boolean).join(" / ")}</span>
          </p>
        )}
        {error && <p className="text-[0.75rem] text-rose-400">{error}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <div className="flex gap-1.5">
        <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${field} px-2.5`} aria-label="Location">
          <option value="">None</option>
          {tree.map(({ loc, depth, label }) => (
            <option key={loc.id} value={loc.id} title={label}>
              {"\u00a0\u00a0\u00a0".repeat(depth)}
              {depth > 0 ? "└ " : ""}
              {loc.name}
              {loc.active ? "" : " (retired)"}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={disabled}
          onClick={startAdding}
          title={value ? "Add a location or a sub-location inside this one" : "Add a location"}
          className="shrink-0 h-9 px-2.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 inline-flex items-center gap-1 text-xs cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" /> Add
        </button>
      </div>
      {path && (
        <p className="text-[0.75rem] text-zinc-500 flex items-center gap-1">
          <CornerDownRight className="w-3 h-3" /> {path}
        </p>
      )}
    </div>
  );
}
