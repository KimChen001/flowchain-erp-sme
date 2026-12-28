// One step on several records, one after another: each is its own command,
// checked by the server on its own, so one refused record holds none of the
// others back. When the server cannot be reached or fails, the rest are left
// as they are rather than tried against it.
export type EachResult<T> = { done: T[]; refused: { record: T; error: unknown }[]; left: T[] };

const isRefusal = (error: unknown) => {
  const status = Number((error as { status?: unknown } | null)?.status);
  return status >= 400 && status < 500 && status !== 401 && status !== 429;
};

export async function runEach<T>(records: T[], send: (record: T) => Promise<unknown>, onProgress: (finished: number) => void = () => {}): Promise<EachResult<T>> {
  const result: EachResult<T> = { done: [], refused: [], left: [] };
  for (const [index, record] of records.entries()) {
    try {
      await send(record);
      result.done.push(record);
    } catch (error) {
      result.refused.push({ record, error });
      if (!isRefusal(error)) {
        result.left = records.slice(index + 1);
        break;
      }
    }
    onProgress(index + 1);
  }
  return result;
}

// The boxes a click changes: its own, or with Shift held every box between
// the last one clicked and it, as in a mail list. `order` is the rows on the
// page that have a box.
export function tickRange(order: string[], last: string, id: string, shift: boolean): string[] {
  const from = order.indexOf(last), to = order.indexOf(id);
  if (!shift || from < 0 || to < 0) return [id];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

// What the ticked records add up to, when they share one currency and every
// amount is known; else null, and no total is shown.
export function sharedTotal(lines: { amount?: number | null; currency?: string | null }[]): { amount: number; currency: string } | null {
  const currency = lines[0]?.currency || "";
  if (lines.length < 2 || !currency) return null;
  if (!lines.every((line) => line.currency === currency && typeof line.amount === "number" && Number.isFinite(line.amount))) return null;
  return { amount: lines.reduce((sum, line) => sum + Number(line.amount), 0), currency };
}
