import React, { useState } from "react";

interface Props {
  label?: string;
  value: string;
  onChange: (val: string) => void;
  suggestions: string[];
  onRecordValue?: (val: string) => void;
  placeholder?: string;
  className?: string;
  required?: boolean;
}

export function DynamicFieldInput({
  label,
  value,
  onChange,
  suggestions,
  onRecordValue,
  placeholder,
  className = "",
  required = false,
}: Props) {
  const [open, setOpen] = useState(false);

  const uniqueSuggestions = Array.from(
    new Set([...suggestions, value].map((s) => s.trim()).filter(Boolean))
  );

  const filtered = uniqueSuggestions.filter((item) =>
    value.trim() ? item.toLowerCase().includes(value.toLowerCase()) : true
  );

  const commit = (val: string) => {
    onChange(val);
    if (val.trim() && onRecordValue) {
      onRecordValue(val.trim());
    }
  };

  return (
    <div className="relative">
      {label && (
        <label className="block text-[11px] font-medium text-zinc-400 mb-1">
          {label}
        </label>
      )}
      <input
        type="text"
        required={required}
        value={value}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          commit(value);
          setTimeout(() => setOpen(false), 140);
        }}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500 ${className}`}
      />
      {open && filtered.length > 0 && (
        <div className="absolute left-0 right-0 mt-1 max-h-36 overflow-y-auto rounded-lg bg-zinc-900 border border-zinc-700 shadow-xl z-50 py-1">
          {filtered.map((opt) => (
            <button
              key={opt}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                commit(opt);
                setOpen(false);
              }}
              className="w-full px-2.5 py-1.5 text-left text-xs text-zinc-200 hover:bg-indigo-600/30 hover:text-white cursor-pointer truncate"
            >
              {opt}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}