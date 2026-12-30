// Whether a filter whose choices come from the records could narrow their
// list: the records differ in what it asks about, or it is in use already
// (from a link, say). With one warehouse or one currency there is nothing to
// choose, and the filter is left out. A record without a value counts as
// different from one with a value: choosing would leave it out.
export function worthFiltering(values: Array<string | null | undefined>, chosen = ""): boolean {
  return Boolean(chosen) || new Set(values.map((value) => value || "")).size > 1;
}
