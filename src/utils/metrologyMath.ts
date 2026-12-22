/**
 * Tolerance and uncertainty spec evaluation.
 *
 * Accepts specs such as:
 *   "0.25"                 plain value in the point's unit
 *   "±0.0005 V"            leading ± (or +/-) and a unit are allowed
 *   "5 mV"                 a unit with an SI prefix is converted to the point's unit (V)
 *   "0.1 + 2%rdg"          % of reading (%rdg, %reading, % of reading, or a bare %)
 *   "0.004%rdg + 0.001%fs" % of full scale (%fs, %full scale, %span, %range)
 *   "0.5ppm"               ppm of reading ("ppm fs" for ppm of full scale)
 *   ".5%rdg", "1e-5"       leading dot and exponents
 *   "(0.002% + 5µV) * 2"   + - * / and parentheses
 *
 * Never uses eval/Function, so it keeps working if a Content Security Policy is turned on.
 */

export interface ToleranceResult {
  /** Absolute tolerance (±) in the point's unit. 0 when there is an error. */
  value: number;
  /** True when the spec depends on the reading or full scale (not a plain constant). */
  isFormula: boolean;
  /** Display text: the rounded value, or "ERR". */
  formatted: string;
  /** Set when the spec can't be read; explains why. */
  error?: string;
}

const SI_PREFIX: Record<string, number> = {
  p: 1e-12,
  n: 1e-9,
  "µ": 1e-6,
  "μ": 1e-6,
  u: 1e-6,
  m: 1e-3,
  c: 1e-2,
  k: 1e3,
  M: 1e6,
  G: 1e9,
};

const RDG_WORDS = ["rdg", "reading", "of reading", "of rdg"];
const FS_WORDS = ["fs", "full scale", "fullscale", "of fs", "of full scale", "span", "range", "of range", "of span"];

/** Scale factor that converts a value in `fromUnit` into `toUnit`, or null if they don't match. */
export function unitScale(fromUnit: string, toUnit: string | undefined): number | null {
  const from = fromUnit.trim();
  const to = (toUnit ?? "").trim();
  if (!to || from === to) return 1;
  // Try every split of each unit into (optional prefix) + base and look for a shared base.
  const splits = (u: string): Array<[number, string]> => {
    const out: Array<[number, string]> = [[1, u]];
    const first = [...u][0];
    if (first && SI_PREFIX[first] !== undefined && u.length > first.length) {
      out.push([SI_PREFIX[first], u.slice(first.length)]);
    }
    return out;
  };
  for (const [fromScale, fromBase] of splits(from)) {
    for (const [toScale, toBase] of splits(to)) {
      if (fromBase === toBase) return fromScale / toScale;
    }
  }
  return null;
}

type Token =
  | { kind: "num"; value: number }
  | { kind: "op"; value: "+" | "-" | "*" | "/" }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "pct" }
  | { kind: "word"; value: string };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const numMatch = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(input.slice(i));
    if (numMatch) {
      tokens.push({ kind: "num", value: parseFloat(numMatch[0]) });
      i += numMatch[0].length;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "×") {
      tokens.push({ kind: "op", value: "*" });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i++;
      continue;
    }
    if (ch === "%") {
      tokens.push({ kind: "pct" });
      i++;
      continue;
    }
    const wordMatch = /^[A-Za-zµμ°Ω]+/.exec(input.slice(i));
    if (wordMatch) {
      tokens.push({ kind: "word", value: wordMatch[0] });
      i += wordMatch[0].length;
      continue;
    }
    throw new Error(`Unexpected character "${ch}"`);
  }
  return tokens;
}

interface EvalContext {
  reading: number;
  fullScale: number;
  unit?: string;
  variables?: Record<string, number>;
}

class Parser {
  private pos = 0;
  /** True once a %rdg / %fs / ppm / variable term is seen. */
  usesReading = false;

  constructor(private tokens: Token[], private ctx: EvalContext) {}

  parse(): number {
    const value = this.expr();
    if (this.pos < this.tokens.length) {
      throw new Error("Unexpected text after the end of the spec");
    }
    return value;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private expr(): number {
    let value = this.term();
    for (let t = this.peek(); t && t.kind === "op" && (t.value === "+" || t.value === "-"); t = this.peek()) {
      this.pos++;
      const rhs = this.term();
      value = t.value === "+" ? value + rhs : value - rhs;
    }
    return value;
  }

  private term(): number {
    let value = this.factor();
    for (let t = this.peek(); t && t.kind === "op" && (t.value === "*" || t.value === "/"); t = this.peek()) {
      this.pos++;
      const rhs = this.factor();
      if (t.value === "/" && rhs === 0) throw new Error("Division by zero");
      value = t.value === "*" ? value * rhs : value / rhs;
    }
    return value;
  }

  private factor(): number {
    const t = this.peek();
    if (t && t.kind === "op" && (t.value === "-" || t.value === "+")) {
      this.pos++;
      const v = this.factor();
      return t.value === "-" ? -v : v;
    }
    return this.primary();
  }

  private primary(): number {
    const t = this.peek();
    if (!t) throw new Error("Spec ends too early");

    if (t.kind === "lparen") {
      this.pos++;
      const v = this.expr();
      if (this.peek()?.kind !== "rparen") throw new Error("Missing closing parenthesis");
      this.pos++;
      return v;
    }

    if (t.kind === "word") {
      const name = t.value.toLowerCase();
      const vars = this.ctx.variables;
      if (vars && name in vars) {
        this.pos++;
        this.usesReading = true;
        return vars[name];
      }
      throw new Error(`"${t.value}" needs a number in front of it`);
    }

    if (t.kind !== "num") throw new Error("Expected a number");
    this.pos++;
    return this.applyQualifier(t.value);
  }

  /** Reads the words that follow a number until the next operator, joined with spaces. */
  private readWords(): string {
    const words: string[] = [];
    while (this.peek()?.kind === "word") {
      words.push((this.peek() as { value: string }).value);
      this.pos++;
    }
    return words.join(" ");
  }

  private applyQualifier(n: number): number {
    const absRdg = Math.abs(this.ctx.reading);
    const absFs = Math.abs(this.ctx.fullScale);
    const next = this.peek();

    if (next?.kind === "pct") {
      this.pos++;
      const words = this.readWords().toLowerCase();
      this.usesReading = true;
      if (words === "" || RDG_WORDS.includes(words)) return (n / 100) * absRdg;
      if (FS_WORDS.includes(words)) {
        if (!absFs) throw new Error("%FS needs a full scale value");
        return (n / 100) * absFs;
      }
      throw new Error(`Unknown "% ${words}" (use %rdg or %fs)`);
    }

    if (next?.kind === "word") {
      const raw = this.readWords();
      const lower = raw.toLowerCase();
      if (lower === "ppm" || lower === "ppm rdg" || lower === "ppm of reading") {
        this.usesReading = true;
        return n * 1e-6 * absRdg;
      }
      if (lower === "ppm fs" || lower === "ppm of fs" || lower === "ppm full scale") {
        if (!absFs) throw new Error("ppm FS needs a full scale value");
        this.usesReading = true;
        return n * 1e-6 * absFs;
      }
      if (["count", "counts", "digit", "digits", "dgt", "lsd"].includes(lower)) {
        throw new Error("Counts/digits need the unit's resolution, which isn't supported yet");
      }
      if (raw.includes(" ")) throw new Error(`Can't read "${raw}"`);
      const scale = unitScale(raw, this.ctx.unit);
      if (scale === null) {
        throw new Error(`Unit "${raw}" doesn't match the point's unit "${this.ctx.unit}"`);
      }
      return n * scale;
    }

    return n;
  }
}

function evaluateSpec(spec: string, ctx: EvalContext): { value: number; usesReading: boolean } {
  // Drop a leading "±" or "+/-"; tolerances are always symmetric here.
  const cleaned = spec.trim().replace(/^(±|\+\/-|\+-)\s*/, "");
  const parser = new Parser(tokenize(cleaned), ctx);
  const value = parser.parse();
  if (!Number.isFinite(value)) throw new Error("Result is not a finite number");
  return { value, usesReading: parser.usesReading };
}

/**
 * Evaluates a tolerance (or uncertainty) spec at a reading.
 * @param formula   the spec text
 * @param reading   the nominal or reading the % / ppm terms apply to
 * @param fullScale range full scale for %fs terms (falls back to the reading)
 * @param unit      the point's unit, used to convert unit suffixes like "mV"
 */
export function evaluateToleranceFormula(
  formula: string,
  reading: number,
  fullScale?: number,
  unit?: string
): ToleranceResult {
  if (!formula.trim()) {
    return { value: 0, isFormula: false, formatted: "0" };
  }
  try {
    const { value, usesReading } = evaluateSpec(formula, {
      reading,
      fullScale: fullScale || reading,
      unit,
    });
    const abs = Math.abs(value);
    return { value: abs, isFormula: usesReading, formatted: formatMetrologyNumber(abs) };
  } catch (err) {
    return {
      value: 0,
      isFormula: true,
      formatted: "ERR",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Formats numbers according to metrology conventions (3 significant digits for tolerances/uncertainties,
 * avoiding floating-point noise like 0.30000000000000004).
 */
export function formatMetrologyNumber(num: number, sigFigs = 3): string {
  if (num === 0) return "0";
  if (!Number.isFinite(num)) return "ERR";
  const abs = Math.abs(num);
  if (abs >= 1000) return num.toFixed(2);
  if (abs < 1e-6) return num.toPrecision(sigFigs);
  const magnitude = Math.floor(Math.log10(abs));
  const decimals = Math.max(0, sigFigs - 1 - magnitude);
  return Number(num.toFixed(Math.min(decimals, 12))).toString();
}

/**
 * Evaluates derived output cells when an asset transforms input -> output (e.g., transducer mV/V or 4-20mA).
 * The formula uses `x` or `input` for the input value, e.g. "x*1e-3" or "4 + input*16/100".
 * Returns the value and, if the formula can't be read, an error message (value is then the input).
 */
export function evaluateDerivedOutputDetailed(
  formula: string,
  inputVal: number
): { value: number; error?: string } {
  if (!formula.trim()) return { value: inputVal };
  try {
    const parser = new Parser(tokenize(formula.trim()), {
      reading: inputVal,
      fullScale: inputVal,
      variables: { x: inputVal, input: inputVal },
    });
    const value = parser.parse();
    if (!Number.isFinite(value)) throw new Error("Result is not a finite number");
    return { value };
  } catch (err) {
    return { value: inputVal, error: err instanceof Error ? err.message : String(err) };
  }
}


/**
 * Parses a typed reading. Unlike parseFloat, rejects partial text like "10.0abc".
 * Returns null for empty or unreadable input.
 */
export function parseReading(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/**
 * Low and high limits for a nominal and a ± tolerance, as text with enough decimals to show the
 * tolerance to two significant figures, e.g. 10 ± 0.0005 → "9.99950" / "10.00050", or to the
 * point's resolution when it has one (resolution 0.0001 → "9.9995").
 */
export function toleranceLimits(
  nominal: number,
  tolerance: number,
  /** When the point has a fixed resolution, limits show to that many decimals. */
  resolution?: number,
  /** ± both ways (default), "+" nominal to nominal + T, "-" nominal − T to nominal. */
  direction: "±" | "+" | "-" = "±"
): { low: number; high: number; lowText: string; highText: string } {
  const tol = Math.abs(tolerance);
  const low = direction === "+" ? nominal : nominal - tol;
  const high = direction === "-" ? nominal : nominal + tol;
  const decimalsOf = (n: number) => {
    const t = String(n);
    if (t.includes("e-")) return Number(t.split("e-")[1]) + (t.split("e-")[0].split(".")[1]?.length ?? 0);
    return t.split(".")[1]?.length ?? 0;
  };
  const tolDecimals = tol > 0 && Number.isFinite(tol) ? Math.max(0, 1 - Math.floor(Math.log10(tol))) : 0;
  const decimals =
    resolution !== undefined && resolution > 0 && Number.isFinite(resolution)
      ? Math.min(12, decimalsOf(resolution))
      : Math.min(12, Math.max(tolDecimals, decimalsOf(nominal)));
  const fmt = (n: number) => (Number.isFinite(n) ? n.toFixed(decimals) : "ERR");
  return { low, high, lowText: fmt(low), highText: fmt(high) };
}

/** A number as plain decimal text, never exponent form: 1e-8 → "0.00000001". For edit boxes. */
export function plainNumber(n: number): string {
  if (!Number.isFinite(n)) return "";
  const t = String(n);
  if (!/e/i.test(t)) return t;
  return n.toFixed(20).replace(/\.?0+$/, "");
}

/** Decimal places a resolution step has: 0.0001 → 4, 0.5 → 1, 1 → 0, 0.00005 → 5. */
export function decimalsOf(resolution: number | undefined): number | undefined {
  if (!resolution || !(resolution > 0)) return undefined;
  const t = plainNumber(resolution);
  const i = t.indexOf(".");
  return i < 0 ? 0 : t.length - i - 1;
}

/**
 * A value shown at a resolution: rounded to the step's decimals, then either padded with zeros
 * to the full resolution (readings: "0.25" → "0.250000") or trimmed of trailing zeros (nominals).
 */
export function formatAtResolution(value: number, resolution: number | undefined, mode: "pad" | "trim"): string {
  const d = decimalsOf(resolution);
  if (d === undefined) return plainNumber(value);
  const fixed = value.toFixed(Math.min(d, 15));
  if (mode === "pad") return fixed.replace(/^-(0\.?0*)$/, "$1");
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "").replace(/^-0$/, "0") : fixed;
}
