// The quantities in a count's boxes once the count has been read again: what
// the server has, except in a box typed in since `before`, which keeps what
// was typed. Someone counting goes on to the next line while the last save is
// still under way.
export function countsAfterRead(server: Record<string, string>, now: Record<string, string>, before: Record<string, string>): Record<string, string> {
  const typedSince = Object.entries(now).filter(([id, value]) => value !== (before[id] ?? ""));
  return { ...server, ...Object.fromEntries(typedSince) };
}
