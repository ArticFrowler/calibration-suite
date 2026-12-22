/**
 * ID helpers.
 * - Internal IDs (rows, sections, contacts, documents): a prefix plus a random UUID, never collide.
 * - Human-facing numbers (asset tags, record IDs, audit IDs): sequential, next after the highest in use.
 *   When the Rust/database side exists, it should hand these out instead.
 */

export function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

/**
 * Next sequential ID like "CAL-1003": finds the highest "<prefix><number>" in use and adds 1.
 * @param prefix   e.g. "CAL-" or "REC-2026-"
 * @param existing IDs already in use
 * @param start    first number when none exist yet
 */
export function nextSequentialId(prefix: string, existing: Iterable<string>, start = 1001): string {
  let max = start - 1;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^${escaped}(\\d+)$`);
  for (const id of existing) {
    const m = pattern.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${max + 1}`;
}

/**
 * Certificate number: "CERT-" plus the finalize date and time to the second, e.g. CERT-20261214-143205.
 * If that number is already taken (two finalized in the same second), adds -2, -3 and so on.
 */
export function makeCertNumber(finalizedAt: Date, existing: Iterable<string>): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const base =
    `CERT-${finalizedAt.getFullYear()}${p(finalizedAt.getMonth() + 1)}${p(finalizedAt.getDate())}` +
    `-${p(finalizedAt.getHours())}${p(finalizedAt.getMinutes())}${p(finalizedAt.getSeconds())}`;
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
