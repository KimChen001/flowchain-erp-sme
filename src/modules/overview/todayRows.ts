// Which of Today's rows show first, and the reorder row's prefilled request.
// Pure functions, so server/domain/today-rows.test.mjs can run them.

// The rows Today shows before "Show all": the earliest row of every kind of
// work, so a long run of one kind (sixty overdue receivables) never hides
// another (the items to reorder), then the next earliest rows until there are
// `count`. They keep the list's order (earliest date first). With more kinds
// than `count`, every kind still gets its row.
export function firstRowsByKind<T extends { kind: string }>(rows: T[], count: number): T[] {
  const picked = new Set<number>();
  const kinds = new Set<string>();
  rows.forEach((row, index) => {
    if (kinds.has(row.kind)) return;
    kinds.add(row.kind);
    picked.add(index);
  });
  for (let index = 0; index < rows.length && picked.size < count; index += 1) picked.add(index);
  return rows.filter((_, index) => picked.has(index));
}

// Today's work as one group per kind (owner 11/13: sixty rows of three lines
// were too much): the groups in the order of their earliest row, each with
// its rows in the list's order (earliest date first).
export function groupsByKind<T extends { kind: string }>(rows: T[]): Array<{ kind: T["kind"]; rows: T[] }> {
  const groups = new Map<string, { kind: T["kind"]; rows: T[] }>();
  for (const row of rows) {
    const group = groups.get(row.kind);
    if (group) group.rows.push(row);
    else groups.set(row.kind, { kind: row.kind, rows: [row] });
  }
  return [...groups.values()];
}

// How many rows of each kind the list holds.
export function rowsPerKind(rows: Array<{ kind: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.kind, (counts.get(row.kind) || 0) + 1);
  return counts;
}

export type ReorderRequest = { itemId: string; supplierId: string | null; quantity: number | null; raisedToMinimum?: boolean };

// The purchase request form prefilled from the reorder list's row for the
// item, as the reorder list's own "Create purchase request" opens it
// (ReorderListPage purchaseRequestHref, shared/purchase-request-prefill.mjs).
// Without a shortfall in the request line's unit the quantity is left for
// the person to enter; a shortfall raised to the supplier's minimum says so
// and hands over the shortfall too.
export function reorderRequestHref(request: ReorderRequest, reason: string, shortfall?: number | null) {
  const params = new URLSearchParams({ itemId: request.itemId, origin: "reorder_list", reason });
  const quantity = request.quantity !== null && request.quantity !== undefined;
  if (quantity) params.set("quantity", String(request.quantity));
  if (quantity && request.raisedToMinimum) {
    params.set("quantityFrom", "supplier_minimum");
    params.set("shortfall", String(shortfall));
  }
  if (request.supplierId) params.set("suppliers", request.supplierId);
  return `/app/procurement/requests?${params.toString()}`;
}

type KeyedRow = { kind: string; recordId: string; date: string | null };
export const todayRowKey = (row: { kind: string; recordId: string }) => `${row.kind}:${row.recordId}`;

// Every row Today's work lists, earliest date first, undated last: the work
// the server sent, the rows it prepared a next step for among it (owner 12/30:
// one list, no second block for those), less what was set aside.
export function todayRows<T extends KeyedRow>(overview: { workItems?: T[]; decisions?: { available?: boolean; waiting?: Array<{ row: unknown }>; setAside?: Array<{ row: unknown }> } } | null | undefined): T[] {
  const decisions = overview?.decisions?.available ? overview.decisions : null;
  const aside = new Set((decisions?.setAside || []).map((entry) => todayRowKey(entry.row as T)));
  const rows = (overview?.workItems || []).filter((row) => !aside.has(todayRowKey(row)));
  const sent = new Set(rows.map(todayRowKey));
  // The server sends the earliest rows of a kind, and every prepared step.
  const prepared = (decisions?.waiting || []).map((entry) => entry.row as T).filter((row) => !sent.has(todayRowKey(row)));
  if (!prepared.length) return rows;
  return [...rows, ...prepared].sort((a, b) => (a.date === b.date ? 0 : !a.date ? 1 : !b.date ? -1 : a.date < b.date ? -1 : 1));
}

// A link to Today may name a kind of work (#reorder_now) or one row of it
// (#purchase_order_overdue:PO-1): Today opens that kind, at that row.
export function todayLinkTarget(hash: string): { kind: string; key: string | null } | null {
  let text = "";
  try { text = decodeURIComponent(hash.replace(/^#/, "")); } catch { return null; }
  const kind = /^[a-z]+(?:_[a-z]+)+/.exec(text)?.[0];
  if (!kind || (text !== kind && text[kind.length] !== ":")) return null;
  return { kind, key: text.length > kind.length + 1 ? text : null };
}

// How many rows of one kind Today's work has: the server's count, less those
// set aside. The response lists only the earliest rows, so this can be more
// than are listed; without a count, those listed.
export function todayKindCount(
  overview: { workByKind?: Record<string, number> } | null | undefined,
  kind: string,
  listed: number,
  setAsideKeys: Set<string>,
) {
  const total = overview?.workByKind?.[kind];
  if (typeof total !== "number") return listed;
  const aside = [...setAsideKeys].filter((key) => key.startsWith(`${kind}:`)).length;
  return Math.max(listed, total - aside);
}

// The counts Today's two tiles and the priorities summary show: Today's work,
// less what was set aside. Both count the
// same rows, so Overdue is never more than Needs action (design audit L6-03,
// L6-04, L7-11).
export type TodayCountSource = {
  workTotal?: number;
  overdue?: number;
  decisions?: { available?: boolean; setAside?: Array<{ key: string; row: { overdueDays: number } }> };
} | null | undefined;

export function todayTileCounts(overview: TodayCountSource, fallbackTotal = 0) {
  const setAside = overview?.decisions?.available ? overview.decisions.setAside || [] : [];
  const keys = new Set(setAside.map((entry) => entry.key));
  return {
    work: Math.max(0, (overview?.workTotal ?? fallbackTotal) - keys.size),
    overdue: Math.max(0, (overview?.overdue ?? 0) - setAside.filter((entry) => entry.row.overdueDays > 0).length),
  };
}
