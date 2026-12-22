/** Shared button styles, so every screen's buttons look and behave the same. */
export const btn = "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg disabled:opacity-40 cursor-pointer";
/** The main action (Save, Apply). */
export const primary = `${btn} bg-indigo-600 hover:bg-indigo-500 text-white`;
/** Other actions. */
export const secondary = `${btn} bg-zinc-800 hover:bg-zinc-700 text-zinc-200`;
/** Cancel and other low-key actions. */
export const quiet = `${btn} text-zinc-300 hover:bg-zinc-800`;
/** A small icon-only button in a table row. */
export const iconBtn = "p-1.5 rounded text-zinc-500 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer";
