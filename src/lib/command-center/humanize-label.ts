// Enum values (HIGH, PARTIALLY_EFFECTIVE) shown to people as words: one capital, spaces, no shouting.
// Text that already has lowercase letters is returned as written.
export function humanizeLabel(value: string): string {
  const t = value.trim();
  if (!t) return "";
  if (t !== t.toUpperCase()) return t;
  const s = t.toLowerCase().replace(/_/g, " ").replace(/^re /, "re-");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
