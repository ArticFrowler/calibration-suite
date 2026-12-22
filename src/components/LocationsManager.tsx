import { useState } from "react";
import { Check, CornerDownRight, MapPin, Pencil, Plus, RotateCcw, Archive, X } from "lucide-react";
import { Toggle } from "./ui/Field";
import * as api from "../data/api";
import { useDb } from "../data/hooks";
import { locationLabel, locationTree } from "../data/views";
import { withToast } from "../utils/notify";

/**
 * Settings › Locations: the location tree. Add a top-level site or building, add sub-locations
 * inside any location (as many levels as needed), rename or move one, and retire ones not used
 * any more. Each change saves straight away and is logged.
 */
export function LocationsManager() {
  const db = useDb();
  const [showRetired, setShowRetired] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string; parentId: string } | null>(null);
  const [addingUnder, setAddingUnder] = useState<string | null>(null); // "" = top level
  const [newName, setNewName] = useState("");

  const rows = locationTree(db.locations, showRetired);
  const assetsAt = (id: string) => db.assets.filter((a) => a.lifecycle === "Active" && a.locationId === id).length;

  const add = () =>
    withToast(api.addLocation(newName, addingUnder || undefined), "Location added")
      .then(() => {
        setNewName("");
        setAddingUnder(null);
      })
      .catch(() => {});

  const addForm = (
    <div className="flex items-center gap-1.5">
      <input
        autoFocus
        value={newName}
        placeholder={addingUnder ? "Sub-location name, e.g. Shelf 03" : "Site or building, e.g. Main Lab"}
        onChange={(e) => setNewName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void add();
          }
          if (e.key === "Escape") setAddingUnder(null);
        }}
        className="flex-1 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 placeholder:text-zinc-600"
      />
      <button type="button" disabled={!newName.trim()} onClick={() => void add()} className="h-8 w-8 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center cursor-pointer" title="Add">
        <Check className="w-4 h-4" />
      </button>
      <button type="button" onClick={() => setAddingUnder(null)} className="h-8 w-8 rounded-lg text-zinc-400 hover:bg-zinc-800 flex items-center justify-center cursor-pointer" title="Cancel">
        <X className="w-4 h-4" />
      </button>
    </div>
  );

  return (
    <section className="p-5 rounded-xl bg-zinc-900/50 border border-zinc-800/80 space-y-3 text-xs">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 font-semibold uppercase tracking-wider text-zinc-300">
          <MapPin className="w-4 h-4 text-indigo-400" />
          Locations
        </div>
        <Toggle checked={showRetired} onChange={setShowRetired} label="Show retired" />
      </div>
      <p className="text-zinc-500">
        Locations nest as deep as you need. An asset shows and prints its full path, e.g. <span className="text-zinc-300">Main Lab / Bay A / Shelf 02</span>.
      </p>

      <div className="rounded-lg border border-zinc-800 divide-y divide-zinc-800/70">
        {rows.map(({ loc, depth }) => {
          const n = assetsAt(loc.id);
          if (editing?.id === loc.id) {
            return (
              <div key={loc.id} className="px-3 py-2 space-y-1.5 bg-indigo-500/5">
                <div className="flex gap-1.5">
                  <input
                    autoFocus
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    className="flex-1 h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                    aria-label="Name"
                  />
                  <select
                    value={editing.parentId}
                    onChange={(e) => setEditing({ ...editing, parentId: e.target.value })}
                    className="w-64 h-8 px-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100"
                    aria-label="Inside"
                  >
                    <option value="">Top level</option>
                    {locationTree(db.locations)
                      .filter((x) => x.loc.id !== loc.id && !x.label.startsWith(`${locationLabel(db.locations, loc.id)} / `))
                      .map((x) => (
                        <option key={x.loc.id} value={x.loc.id}>
                          Inside {x.label}
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      withToast(api.updateLocation(loc.id, editing.name, editing.parentId || undefined), "Location saved")
                        .then(() => setEditing(null))
                        .catch(() => {})
                    }
                    className="h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                  >
                    Save
                  </button>
                  <button type="button" onClick={() => setEditing(null)} className="h-8 px-3 rounded-lg text-zinc-300 hover:bg-zinc-800 cursor-pointer">
                    Cancel
                  </button>
                </div>
                <p className="text-zinc-500">
                  Will show as{" "}
                  <span className="text-zinc-300">
                    {[locationLabel(db.locations, editing.parentId), editing.name.trim()].filter(Boolean).join(" / ")}
                  </span>
                  ; its sub-locations move with it.
                </p>
              </div>
            );
          }
          return (
            <div key={loc.id}>
              <div className={`px-3 py-1.5 flex items-center gap-2 group ${loc.active ? "" : "opacity-50"}`} style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>
                {depth > 0 && <CornerDownRight className="w-3 h-3 text-zinc-600" />}
                <span className={depth === 0 ? "font-semibold text-zinc-100" : "text-zinc-200"}>{loc.name}</span>
                {!loc.active && <span className="text-zinc-500">(retired)</span>}
                {n > 0 && <span className="text-zinc-500">{n} asset{n === 1 ? "" : "s"}</span>}
                <span className="ml-auto flex items-center gap-1 opacity-60 group-hover:opacity-100">
                  {loc.active && (
                    <button
                      type="button"
                      onClick={() => {
                        setAddingUnder(loc.id);
                        setNewName("");
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-zinc-300 hover:bg-zinc-800 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Sub-location
                    </button>
                  )}
                  <button type="button" title="Rename or move" onClick={() => setEditing({ id: loc.id, name: loc.name, parentId: loc.parentId ?? "" })} className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer" aria-label={`Edit ${loc.name}`}>
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  {loc.active ? (
                    <button
                      type="button"
                      title="Retire (with its sub-locations)"
                      onClick={() => withToast(api.setLocationActive(loc.id, false), `${loc.name} retired`).catch(() => {})}
                      className="p-1 rounded text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                      aria-label={`Retire ${loc.name}`}
                    >
                      <Archive className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <button type="button" title="Restore" onClick={() => withToast(api.setLocationActive(loc.id, true), `${loc.name} restored`).catch(() => {})} className="p-1 rounded text-emerald-300 hover:bg-zinc-800 cursor-pointer" aria-label={`Restore ${loc.name}`}>
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                </span>
              </div>
              {addingUnder === loc.id && <div className="pb-2 pr-3" style={{ paddingLeft: `${2 + depth * 1.25}rem` }}>{addForm}</div>}
            </div>
          );
        })}
        {rows.length === 0 && <div className="px-3 py-4 text-zinc-500">No locations yet.</div>}
      </div>
      {addingUnder === "" ? (
        addForm
      ) : (
        <button
          type="button"
          onClick={() => {
            setAddingUnder("");
            setNewName("");
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 text-indigo-400" /> Add site or building
        </button>
      )}
    </section>
  );
}
