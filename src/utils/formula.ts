/**
 * Formulas for calculated rows on a sheet (thread plug pitch diameter, averages, differences…).
 * Names refer to other rows' tags; anything else is a plain number. Supports + − × ÷ ^,
 * brackets and a few functions. No unit handling: rows should share units, or convert in the formula.
 *
 *   evaluateFormula("M - 3*W + 0.866025*P", { M: 0.2701, W: 0.0361, P: 0.05 })
 */

export interface FormulaResult {
  value?: number;
  error?: string;
  /** Tags the formula uses, in order of first use. */
  refs: string[];
}

type Tok = { t: "num"; v: number } | { t: "id"; v: string } | { t: "op"; v: string } | { t: "(" } | { t: ")" } | { t: "," };

const FUNCS: Record<string, { n: number | "any"; f: (...a: number[]) => number }> = {
  sqrt: { n: 1, f: Math.sqrt },
  abs: { n: 1, f: Math.abs },
  sin: { n: 1, f: Math.sin },
  cos: { n: 1, f: Math.cos },
  tan: { n: 1, f: Math.tan },
  asin: { n: 1, f: Math.asin },
  acos: { n: 1, f: Math.acos },
  atan: { n: 1, f: Math.atan },
  rad: { n: 1, f: (d) => (d * Math.PI) / 180 },
  deg: { n: 1, f: (r) => (r * 180) / Math.PI },
  log10: { n: 1, f: Math.log10 },
  ln: { n: 1, f: Math.log },
  exp: { n: 1, f: Math.exp },
  round: { n: 2, f: (x, d) => Number(x.toFixed(Math.max(0, Math.min(12, d)))) },
  min: { n: "any", f: Math.min },
  max: { n: "any", f: Math.max },
  avg: { n: "any", f: (...a) => a.reduce((s, x) => s + x, 0) / a.length },
  range: { n: "any", f: (...a) => Math.max(...a) - Math.min(...a) },
};
const CONSTS: Record<string, number> = { pi: Math.PI };

/** Names a formula can't use as a row tag. */
export const RESERVED_NAMES = [...Object.keys(FUNCS), ...Object.keys(CONSTS)];

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) {
      out.push({ t: "num", v: parseFloat(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) {
      out.push({ t: "id", v: id[0] });
      i += id[0].length;
      continue;
    }
    if ("+-*/^".includes(c)) out.push({ t: "op", v: c });
    else if (c === "×") out.push({ t: "op", v: "*" });
    else if (c === "÷") out.push({ t: "op", v: "/" });
    else if (c === "−") out.push({ t: "op", v: "-" });
    else if (c === "(") out.push({ t: "(" });
    else if (c === ")") out.push({ t: ")" });
    else if (c === ",") out.push({ t: "," });
    else throw new Error(`Can't read "${c}"`);
    i++;
  }
  return out;
}

/** Tags a formula refers to (without working it out). */
export function formulaRefs(src: string): string[] {
  try {
    const seen: string[] = [];
    const toks = lex(src);
    toks.forEach((t, i) => {
      if (t.t !== "id") return;
      const lower = t.v.toLowerCase();
      if (toks[i + 1]?.t === "(" && FUNCS[lower]) return;
      if (lower in CONSTS) return;
      if (!seen.some((s) => s.toLowerCase() === lower)) seen.push(t.v);
    });
    return seen;
  } catch {
    return [];
  }
}

/**
 * Works out a formula. `vars` keys are matched without regard to case. A name with no value yet
 * gives `missing` instead of an error, so a run can wait for the reading.
 */
export function evaluateFormula(src: string, vars: Record<string, number | undefined>): FormulaResult & { missing?: string[] } {
  const refs = formulaRefs(src);
  if (!src.trim()) return { refs, error: "No formula" };
  const lower: Record<string, number | undefined> = {};
  for (const [k, v] of Object.entries(vars)) lower[k.toLowerCase()] = v;
  const unknown = refs.filter((r) => !(r.toLowerCase() in lower));
  if (unknown.length) return { refs, error: `Unknown name${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}` };
  const missing = refs.filter((r) => lower[r.toLowerCase()] === undefined);
  let toks: Tok[];
  try {
    toks = lex(src);
  } catch (e) {
    return { refs, error: (e as Error).message };
  }
  let p = 0;
  const peek = () => toks[p];
  const expr = (): number => {
    let v = term();
    for (let t = peek(); t?.t === "op" && (t.v === "+" || t.v === "-"); t = peek()) {
      p++;
      const r = term();
      v = t.v === "+" ? v + r : v - r;
    }
    return v;
  };
  const term = (): number => {
    let v = unary();
    for (let t = peek(); t?.t === "op" && (t.v === "*" || t.v === "/"); t = peek()) {
      p++;
      const r = unary();
      if (t.v === "/" && r === 0) throw new Error("Division by zero");
      v = t.v === "*" ? v * r : v / r;
    }
    return v;
  };
  const unary = (): number => {
    const t = peek();
    if (t?.t === "op" && (t.v === "-" || t.v === "+")) {
      p++;
      const v = unary();
      return t.v === "-" ? -v : v;
    }
    return power();
  };
  const power = (): number => {
    const base = primary();
    const t = peek();
    if (t?.t === "op" && t.v === "^") {
      p++;
      return Math.pow(base, unary());
    }
    return base;
  };
  const primary = (): number => {
    const t = peek();
    if (!t) throw new Error("The formula ends too early");
    if (t.t === "num") {
      p++;
      return t.v;
    }
    if (t.t === "(") {
      p++;
      const v = expr();
      if (peek()?.t !== ")") throw new Error("Missing )");
      p++;
      return v;
    }
    if (t.t === "id") {
      p++;
      const name = t.v.toLowerCase();
      if (peek()?.t === "(" && FUNCS[name]) {
        p++;
        const args: number[] = [];
        if (peek()?.t !== ")") {
          args.push(expr());
          while (peek()?.t === ",") {
            p++;
            args.push(expr());
          }
        }
        if (peek()?.t !== ")") throw new Error(`Missing ) after ${t.v}(`);
        p++;
        const fn = FUNCS[name];
        if (fn.n !== "any" && args.length !== fn.n) throw new Error(`${t.v}() takes ${fn.n} value${fn.n === 1 ? "" : "s"}`);
        if (fn.n === "any" && !args.length) throw new Error(`${t.v}() needs at least one value`);
        return fn.f(...args);
      }
      if (name in CONSTS) return CONSTS[name];
      const v = lower[name];
      // Placeholder while a reading is missing; the result is thrown away below.
      return v === undefined ? 1 : v;
    }
    throw new Error("Unexpected symbol");
  };
  try {
    const v = expr();
    if (p < toks.length) throw new Error("Unexpected text at the end");
    if (missing.length) return { refs, missing };
    if (!Number.isFinite(v)) return { refs, error: "The result isn't a number" };
    return { refs, value: v };
  } catch (e) {
    return { refs, error: (e as Error).message };
  }
}

/** Ready-made formulas offered in the sheet designer. */
export const FORMULA_EXAMPLES: { label: string; formula: string; tags: string; note: string }[] = [
  {
    label: "Thread plug pitch diameter (3-wire, 60° thread)",
    formula: "M - 3*W + 0.866025*P",
    tags: "M = measurement over wires, W = wire size, P = pitch (1 / threads per inch)",
    note: "Simplified 60° formula; add lead-angle and compression corrections for tight tolerances.",
  },
  {
    label: "Thread pitch diameter, any flank angle",
    formula: "M - W*(1 + 1/sin(rad(A/2))) + (P/2)/tan(rad(A/2))",
    tags: "M, W, P as above; A = included thread angle in degrees",
    note: "",
  },
  { label: "Average of readings", formula: "avg(A, B, C)", tags: "A, B, C = readings", note: "" },
  { label: "Out of round / taper (spread)", formula: "range(A, B, C)", tags: "A, B, C = readings at each position", note: "" },
  { label: "Difference", formula: "A - B", tags: "A, B = readings", note: "" },
  { label: "Percent error", formula: "(A - N) / N * 100", tags: "A = reading, N = nominal row", note: "" },
];
