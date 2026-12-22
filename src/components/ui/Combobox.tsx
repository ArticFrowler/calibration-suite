import { useId, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

/**
 * A text box with a list to pick from. Typing filters the list; anything can still be typed.
 * Arrow keys move through the list, Enter picks, Escape closes.
 */
export function Combobox({
  value,
  onChange,
  options,
  placeholder,
  ariaLabel,
  invalid,
  className,
  emptyText = "Nothing known yet. Type a new one.",
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder?: string;
  ariaLabel?: string;
  invalid?: boolean;
  className?: string;
  emptyText?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [typed, setTyped] = useState(false);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const q = value.trim().toLowerCase();
    // Until something is typed, show the whole list so it can be browsed.
    if (!typed || !q) return options.slice(0, 50);
    const starts = options.filter((o) => o.toLowerCase().startsWith(q));
    const has = options.filter((o) => !o.toLowerCase().startsWith(q) && o.toLowerCase().includes(q));
    return [...starts, ...has].slice(0, 50);
  }, [options, value, typed]);

  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setTyped(false);
  };

  return (
    <div
      ref={box}
      className="relative"
      onBlur={(e) => {
        if (!box.current?.contains(e.relatedTarget as Node)) setOpen(false);
      }}
    >
      <input
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        value={value}
        placeholder={placeholder}
        onFocus={() => {
          setOpen(true);
          setActive(0);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          setTyped(true);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(a + 1, shown.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter" && open && shown[active] !== undefined && typed) {
            e.preventDefault();
            pick(shown[active]);
          } else if (e.key === "Escape" && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
        className={`w-full h-9 pl-3 pr-8 rounded-lg bg-zinc-950 border text-zinc-100 placeholder:text-zinc-600 focus:outline-none ${
          invalid ? "border-rose-500/70 focus:border-rose-500" : "border-zinc-800 focus:border-indigo-500"
        } ${className ?? ""}`}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Show the list"
        onMouseDown={(e) => {
          e.preventDefault();
          setTyped(false);
          setOpen((o) => !o);
        }}
        className="absolute right-1 top-1/2 -translate-y-1/2 p-1.5 text-zinc-500 hover:text-zinc-200 cursor-pointer"
      >
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
      {open && (shown.length > 0 || !typed || !value.trim()) && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 w-full max-h-60 overflow-y-auto rounded-lg bg-zinc-900 border border-zinc-700 shadow-xl py-1">
          {shown.length === 0 && <li className="px-3 py-2 text-zinc-500">{emptyText}</li>}
          {shown.map((o, i) => (
            <li
              key={o}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(o);
              }}
              onMouseEnter={() => setActive(i)}
              className={`px-3 py-1.5 cursor-pointer ${i === active ? "bg-indigo-500/20 text-zinc-50" : "text-zinc-200"} ${o === value ? "font-semibold" : ""}`}
            >
              {o}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
