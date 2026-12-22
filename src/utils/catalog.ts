import type { DbState } from "../data/store";
import type { SheetArchetype } from "../types/metrology";

/**
 * Makes and models the lab already knows: from assets and sheets, plus a starter list of common
 * metrology makers. Used by the make/model pickers, the typo check and the auto names.
 */

/** Common makers, so a new lab's first entries are still checked for typos. */
export const COMMON_MAKES = [
  "Fluke",
  "Keysight",
  "Agilent",
  "Tektronix",
  "Keithley",
  "Rohde & Schwarz",
  "Anritsu",
  "Additel",
  "Druck",
  "Ashcroft",
  "Mensor",
  "Crystal Engineering",
  "Wika",
  "Mitutoyo",
  "Starrett",
  "Brown & Sharpe",
  "Mahr",
  "Fowler",
  "Vermont Gage",
  "Meyer Gage",
  "Trimos",
  "Pratt & Whitney",
  "CDI",
  "Mountz",
  "Norbar",
  "Snap-on",
  "Proto",
  "Chatillon",
  "Mark-10",
  "Omega",
  "Hart Scientific",
  "Beamex",
  "Yokogawa",
  "Hioki",
  "Megger",
  "Extech",
];

const UNIVERSAL = /^(universal|any|all|all models|any make|generic|n\/a|-|—)?$/i;

/** True for blank or "Universal"/"All Models" style values that mean "any". */
export function isAnyValue(v: string | undefined): boolean {
  return UNIVERSAL.test((v ?? "").trim());
}

/** Letters and digits only, lower case: "500-196-30" and "500 196 30" compare equal. */
export function normalize(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function count<T extends string>(values: T[]): Map<string, { value: string; uses: number }> {
  const m = new Map<string, { value: string; uses: number }>();
  for (const raw of values) {
    const v = raw.trim();
    if (!v || isAnyValue(v)) continue;
    const key = v.toLowerCase();
    const hit = m.get(key);
    if (hit) hit.uses += 1;
    else m.set(key, { value: v, uses: 1 });
  }
  return m;
}

/** Every known make, most used first, then the common list. */
export function knownMakes(db: DbState): string[] {
  const used = count([...db.assets.map((a) => a.manufacturer), ...db.templates.map((t) => t.make)]);
  const list = [...used.values()].sort((a, b) => b.uses - a.uses || a.value.localeCompare(b.value)).map((x) => x.value);
  const seen = new Set(list.map((x) => x.toLowerCase()));
  for (const m of COMMON_MAKES) if (!seen.has(m.toLowerCase())) list.push(m);
  return list;
}

/** Models seen for this make (any make when blank), most used first. */
export function knownModels(db: DbState, make: string): string[] {
  const any = isAnyValue(make);
  const mk = make.trim().toLowerCase();
  const models = [
    ...db.assets.filter((a) => any || a.manufacturer.trim().toLowerCase() === mk).map((a) => a.model),
    ...db.templates.filter((t) => any || t.make.trim().toLowerCase() === mk).map((t) => t.model),
  ];
  return [...count(models).values()].sort((a, b) => b.uses - a.uses || a.value.localeCompare(b.value)).map((x) => x.value);
}

/** Edit distance (Damerau: a swap of two letters counts as one). */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/**
 * Known values that look like what was typed but aren't it exactly: different spelling, case,
 * spacing or dashes, or a letter or two off. Empty when the value is known as typed, or nothing is close.
 */
export function similarTo(input: string, known: string[], max = 3): string[] {
  const v = input.trim();
  if (!v || isAnyValue(v)) return [];
  if (known.some((k) => k === v)) return [];
  const n = normalize(v);
  if (!n) return [];
  const scored: { k: string; score: number }[] = [];
  for (const k of known) {
    const kn = normalize(k);
    if (!kn) continue;
    let score: number | null = null;
    if (kn === n) score = 0; // same apart from case, spaces or punctuation
    else {
      const allowed = Math.max(1, Math.floor(Math.max(n.length, kn.length) / 4));
      const dist = editDistance(n, kn);
      if (dist <= allowed) score = dist;
      else if (n.length >= 4 && kn.length >= 4 && (kn.startsWith(n) || n.startsWith(kn)) && Math.abs(kn.length - n.length) <= 2) score = allowed + 1;
    }
    if (score !== null) scored.push({ k, score });
  }
  return scored.sort((a, b) => a.score - b.score).slice(0, max).map((x) => x.k);
}

/** The description most often used for this make and model, if any asset has one. */
export function usualDescription(db: DbState, make: string, model: string): string | undefined {
  if (!model.trim()) return undefined;
  const hits = db.assets.filter((a) => a.manufacturer.trim().toLowerCase() === make.trim().toLowerCase() && normalize(a.model) === normalize(model));
  const c = count(hits.map((a) => a.name));
  return [...c.values()].sort((a, b) => b.uses - a.uses)[0]?.value;
}

/** A description built from what's entered: "Fluke 87V Digital Multimeter". */
export function suggestedDescription(db: DbState, make: string, model: string, subtypeName: string): string {
  const usual = usualDescription(db, make, model);
  if (usual) return usual;
  return [isAnyValue(make) ? "" : make.trim(), isAnyValue(model) ? "" : model.trim(), subtypeName.trim()].filter(Boolean).join(" ");
}

/** A sheet name: "Fluke 729 Pressure Calibrator", or "Caliper (any make)" when it fits every model. */
export function suggestedSheetName(make: string, model: string, subtypeName: string): string {
  const anyMake = isAnyValue(make);
  const anyModel = isAnyValue(model);
  if (anyMake && anyModel) return subtypeName ? `${subtypeName} (any make)` : "";
  if (anyModel) return [make.trim(), subtypeName, "(all models)"].filter(Boolean).join(" ");
  return [anyMake ? "" : make.trim(), model.trim(), subtypeName].filter(Boolean).join(" ");
}

/** The kind of sheet (presets, units) that suits a type and subtype, worked out from their names. */
export function archetypeFor(typeName: string, subtypeName: string): SheetArchetype {
  const s = `${subtypeName} ${typeName}`.toLowerCase();
  const sub = subtypeName.toLowerCase();
  const test = (re: RegExp) => re.test(sub) || re.test(s);
  if (/\brf\b|microwave|power sensor|spectrum|signal gen|network anal|attenuat/.test(sub)) return "RF & Microwave";
  if (test(/temp|rtd|thermo|therm/)) return "Temperature / RTD";
  if (test(/pressure|vacuum|pneumatic|manometer|barometer/)) return "Pressure / Pneumatic";
  if (test(/torque|force|load cell|dynamometer|mechanical|scale|balance|mass/)) return "Mechanical / Torque";
  if (test(/dimension|caliper|micrometer|pin|gauge block|gage block|ring|plug|thread|height|indicator|ulm|length/)) return "Dimensional";
  if (test(/electr|multimeter|dmm|meter|calibrator|oscillo|power supply|resist|clamp/)) return "Electrical / Multifunction";
  if (test(/\brf\b/)) return "RF & Microwave";
  return "Generic Custom";
}
