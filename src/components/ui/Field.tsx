import { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

/**
 * Shared form pieces (C5), so field styling changes in one place.
 *   <Field label="Name" error={errors.name}><TextInput value=… onChange=… /></Field>
 */

const base =
  "w-full rounded-lg bg-zinc-950 border text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500 disabled:opacity-50";

export function Field({
  label,
  hint,
  error,
  required,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block space-y-1.5 text-xs ${className ?? ""}`}>
      <span className="block text-zinc-400">
        {label}
        {required && <span className="text-rose-400"> *</span>}
      </span>
      {children}
      {error ? (
        <span className="block text-[0.75rem] text-rose-400">{error}</span>
      ) : hint ? (
        <span className="block text-[0.75rem] text-zinc-500">{hint}</span>
      ) : null}
    </label>
  );
}

export function TextInput({
  invalid,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return (
    <input
      type="text"
      {...rest}
      className={`${base} h-9 px-3 ${invalid ? "border-rose-500/70" : "border-zinc-800"} ${className ?? ""}`}
    />
  );
}

export function Select({
  invalid,
  className,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }) {
  return (
    <select
      {...rest}
      className={`${base} h-9 px-2.5 ${invalid ? "border-rose-500/70" : "border-zinc-800"} ${className ?? ""}`}
    >
      {children}
    </select>
  );
}

export function TextArea({
  invalid,
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }) {
  return (
    <textarea
      {...rest}
      className={`${base} px-3 py-2 ${invalid ? "border-rose-500/70" : "border-zinc-800"} ${className ?? ""}`}
    />
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  disabled?: boolean;
  hint?: ReactNode;
}) {
  return (
    <label className={`flex items-start gap-3 text-xs ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors ${
          checked ? "bg-indigo-600" : "bg-zinc-700"
        }`}
      >
        <span
          className={`absolute left-0 top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
            checked ? "translate-x-4" : "translate-x-0.5"
          }`}
        />
      </button>
      <span className="space-y-0.5">
        <span className="block text-zinc-200 whitespace-nowrap">{label}</span>
        {hint && <span className="block text-[0.75rem] text-zinc-500">{hint}</span>}
      </span>
    </label>
  );
}
