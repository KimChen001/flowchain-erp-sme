// One search box over several fields: every word typed is found somewhere in
// them, ignoring case. "acme teacup" finds Acme's order for a teacup.
export function matchesSearch(query: string, fields: ReadonlyArray<unknown>): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = fields.filter(Boolean).join("\n").toLowerCase();
  return words.every((word) => text.includes(word));
}
