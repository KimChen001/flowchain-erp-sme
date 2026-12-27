// The audit log's shape on screen: its entries by day, and entries of one kind
// recorded one after another folded behind the first of them.
type Entry = { id: string; module: string; action: string; actor?: { name?: string }; entity?: { type?: string } };
export type AuditRun<T> = { first: T; rest: T[] };

// Fewer than this in a row stay as rows of their own.
export const RUN_MINIMUM = 4;

const kindOf = (entry: Entry) => [entry.module, entry.action, entry.actor?.name || '', entry.entity?.type || ''].join('\u0000');

export function auditDays<T extends Entry>(entries: T[], dayOf: (entry: T) => string, limit = Infinity) {
  const all: Array<{ day: string; run: AuditRun<T> }> = [];
  for (let start = 0; start < entries.length;) {
    const day = dayOf(entries[start]), kind = kindOf(entries[start]);
    let end = start + 1;
    while (end < entries.length && kindOf(entries[end]) === kind && dayOf(entries[end]) === day) end += 1;
    const alike = entries.slice(start, end);
    if (alike.length >= RUN_MINIMUM) all.push({ day, run: { first: alike[0], rest: alike.slice(1) } });
    else for (const first of alike) all.push({ day, run: { first, rest: [] } });
    start = end;
  }
  const days: Array<{ day: string; runs: AuditRun<T>[] }> = [];
  let shown = 0;
  for (const { day, run } of all.slice(0, limit)) {
    if (days[days.length - 1]?.day !== day) days.push({ day, runs: [] });
    days[days.length - 1].runs.push(run);
    shown += 1 + run.rest.length;
  }
  return { days, runs: all.length, shown };
}
