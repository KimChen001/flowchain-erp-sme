// Whether a filter whose choices come from the records could narrow their
// list: the records differ in what it asks about, or it is in use already
// (from a link, say). With one warehouse or one currency there is nothing to
// choose, and the filter is left out. A record without a value counts as
// different from one with a value: choosing would leave it out.
export function worthFiltering(values: Array<string | null | undefined>, chosen = ""): boolean {
  return Boolean(chosen) || new Set(values.map((value) => value || "")).size > 1;
}

// Whether a list is long enough to search: one that is read at a glance has no
// search row, unless a search or a filter is in use already.
const AT_A_GLANCE = 7;
export function worthSearching(count: number, inUse = false): boolean {
  return inUse || count > AT_A_GLANCE;
}
