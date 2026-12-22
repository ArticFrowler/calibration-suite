/**
 * A titled list of checkboxes for filter sidebars (C5). Empty selection = no filter.
 */
export function FilterGroup({
  title,
  options,
  selected,
  onChange,
  renderLabel,
}: {
  title: string;
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  renderLabel?: (option: string) => React.ReactNode;
}) {
  if (options.length === 0) return null;
  const toggle = (opt: string) =>
    onChange(selected.includes(opt) ? selected.filter((x) => x !== opt) : [...selected, opt]);
  return (
    <div className="space-y-1.5 pt-3 border-t border-zinc-800/80">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-zinc-300">{title}</span>
        {selected.length > 0 && (
          <button
            type="button"
            onClick={() => onChange([])}
            className="text-[0.75rem] text-zinc-500 hover:text-zinc-300 cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>
      {options.map((opt) => (
        <label key={opt} className="flex items-center gap-2 text-zinc-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={selected.includes(opt)}
            onChange={() => toggle(opt)}
            className="accent-indigo-500"
          />
          <span className="truncate">{renderLabel ? renderLabel(opt) : opt}</span>
        </label>
      ))}
    </div>
  );
}
