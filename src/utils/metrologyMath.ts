/**
 * Evaluates metrology tolerance strings such as:
 * - "0.1 + 2%rdg"
 * - "0.004%rdg + 0.001%fs"
 * - "0.25"
 * Applies significant-figure metrology rounding based on resolution/tolerance magnitude.
 */
export function evaluateToleranceFormula(
  formula: string,
  reading: number,
  fullScale: number
): { value: number; isFormula: boolean; formatted: string } {
  const cleaned = formula.trim().toLowerCase();
  if (!cleaned) {
    return { value: 0, isFormula: false, formatted: "0" };
  }

  // Pure numeric constant -> not formula-locked
  if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(cleaned)) {
    const num = parseFloat(cleaned);
    return {
      value: Math.abs(num),
      isFormula: false,
      formatted: formatMetrologyNumber(Math.abs(num)),
    };
  }

  // Compound expression with %rdg, %reading, %fs, %span, ppm
  const absRdg = Math.abs(reading);
  const absFs = Math.abs(fullScale || reading || 1);

  let expr = cleaned
    .replace(/(\d+(\.\d+)?)\s*%\s*(rdg|reading)/g, (_, n) => `(${parseFloat(n) / 100} * ${absRdg})`)
    .replace(/(\d+(\.\d+)?)\s*%\s*(fs|fullscale|span)/g, (_, n) => `(${parseFloat(n) / 100} * ${absFs})`)
    .replace(/(\d+(\.\d+)?)\s*ppm/g, (_, n) => `(${parseFloat(n) * 1e-6} * ${absRdg})`);

  // Safe arithmetic evaluation (only digits, operators, decimals, parens, spaces)
  if (!/^[0-9+\-*/().\s]+$/.test(expr)) {
    return { value: 0, isFormula: true, formatted: "ERR" };
  }

  try {
    // eslint-disable-next-line no-new-func
    const raw = Function(`"use strict"; return (${expr});`)();
    const val = typeof raw === "number" && Number.isFinite(raw) ? Math.abs(raw) : 0;
    return {
      value: val,
      isFormula: true,
      formatted: formatMetrologyNumber(val),
    };
  } catch {
    return { value: 0, isFormula: true, formatted: "ERR" };
  }
}

/**
 * Formats numbers according to metrology conventions (3 significant digits for tolerances/uncertainties,
 * avoiding floating-point noise like 0.30000000000000004).
 */
export function formatMetrologyNumber(num: number, sigFigs = 3): string {
  if (num === 0) return "0";
  const abs = Math.abs(num);
  if (abs >= 1000) return num.toFixed(2);
  const magnitude = Math.floor(Math.log10(abs));
  const decimals = Math.max(0, sigFigs - 1 - magnitude);
  return Number(num.toFixed(Math.min(decimals, 8))).toString();
}

/**
 * Evaluates derived output cells when an asset transforms input -> output (e.g., transducer mV/V or 4-20mA).
 */
export function evaluateDerivedOutput(formula: string, inputVal: number): number {
  if (!formula.trim()) return inputVal;
  const expr = formula.toLowerCase().replace(/\bx\b|\binput\b/g, `(${inputVal})`);
  if (!/^[0-9+\-*/().\s]+$/.test(expr)) return inputVal;
  try {
    // eslint-disable-next-line no-new-func
    const res = Function(`"use strict"; return (${expr});`)();
    return typeof res === "number" && Number.isFinite(res) ? res : inputVal;
  } catch {
    return inputVal;
  }
}