// A form stays open while it is saved, and the person goes on typing. When the
// answer comes back the form takes what was saved, except where it was changed
// after it was sent: that stays, still unsaved, instead of being replaced
// without a word.
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const same = (left: unknown, right: unknown) => Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right);

/** `saved` as the server has it, `now` as the form stands, `sent` as it stood when Save was pressed. */
export function keepTyped<T>(saved: T, now: T, sent: T): T {
  if (same(now, sent)) return saved;
  if (!isRecord(saved) || !isRecord(now) || !isRecord(sent)) return now;
  const kept: Record<string, unknown> = { ...saved };
  for (const key of Object.keys(now)) if (!same(now[key], sent[key])) kept[key] = keepTyped(saved[key], now[key], sent[key]);
  return kept as T;
}
