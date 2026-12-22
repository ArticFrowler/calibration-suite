import { useEffect, useState } from "react";
import { formatAtResolution, parseReading, plainNumber } from "../utils/metrologyMath";

interface Props {
  value: number;
  onChange: (value: number) => void;
  readOnly?: boolean;
  className?: string;
  placeholder?: string;
  /** Shown rounded to this step, trailing zeros trimmed, when not being typed in. */
  resolution?: number;
  ariaLabel?: string;
}

/**
 * Number box that keeps what you type ("-", "0.", "1e-") while you're still typing,
 * and only reports a value once the text is a complete number.
 */
export function NumericInput({ value, onChange, readOnly, className, placeholder, resolution, ariaLabel }: Props) {
  const show = (v: number) => (resolution ? formatAtResolution(v, resolution, "trim") : plainNumber(v));
  const [text, setText] = useState(() => show(value));

  // Follow changes made from outside (generator, derived formula, a new resolution) unless the text already means that value.
  useEffect(() => {
    if (parseReading(text) !== value || (readOnly && text !== show(value))) setText(show(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, resolution]);

  const invalid = text.trim() !== "" && parseReading(text) === null;

  return (
    <input
      type="text"
      inputMode="decimal"
      readOnly={readOnly}
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        const parsed = parseReading(next);
        if (parsed !== null) onChange(parsed);
      }}
      onBlur={() => {
        if (parseReading(text) === null || resolution) setText(show(value));
      }}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      className={`${className ?? ""} ${invalid ? "!border-rose-500/70" : ""}`}
    />
  );
}

/**
 * Like NumericInput, but blank is allowed and means "not set" (full scale, a point's resolution).
 * `positive` refuses zero and negatives.
 */
export function OptionalNumericInput({
  value,
  onChange,
  positive,
  className,
  placeholder,
  ariaLabel,
}: {
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  positive?: boolean;
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const show = (v: number | undefined) => (v === undefined ? "" : plainNumber(v));
  const [text, setText] = useState(() => show(value));
  const parse = (t: string): number | undefined | null => {
    if (t.trim() === "") return undefined;
    const n = parseReading(t);
    if (n === null || (positive && !(n > 0))) return null;
    return n;
  };

  useEffect(() => {
    if (parse(text) !== value) setText(show(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const invalid = parse(text) === null;

  return (
    <input
      type="text"
      inputMode="decimal"
      placeholder={placeholder}
      aria-label={ariaLabel}
      value={text}
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        const parsed = parse(next);
        if (parsed !== null) onChange(parsed);
      }}
      onBlur={() => {
        if (parse(text) === null) setText(show(value));
      }}
      aria-invalid={invalid || undefined}
      className={`${className ?? ""} ${invalid ? "!border-rose-500/70" : ""}`}
    />
  );
}
