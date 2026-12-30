// Where the reader was. Each page visited in this tab is a place: its address
// with the filters and page number, how far it was scrolled, and the row that
// was opened from it. Coming back to a list then shows it as it was left.
// Kept in memory only, so nothing about the records outlives the tab.

export type PlaceRow = { name: string; index: number };
/** A record a list links to: its page, its link (with the way back) and its row. */
export type PlaceRecord = { path: string; to: string; name: string; index: number };
/** `top` is how far the page was scrolled, `tableTop` its long table in its own
 * box, `kept` what the page asked to find again (its search, filters, page number),
 * `records` what it listed when one of them was opened. */
export type Place = { path: string; url: string; top: number; tableTop: number; row: PlaceRow | null; kept: Map<string, unknown>; records: PlaceRecord[]; from: Place | null };
export type Arrival = {
  /** The router's key for this history entry. */
  key: string;
  path: string;
  search: string;
  type: "POP" | "PUSH" | "REPLACE";
  /** Chosen in the menu, the tabs or the header: a new start, not a way back. */
  fresh: boolean;
};

const KEYS_KEPT = 200;
const STEPS_KEPT = 30;

export function createPlaces() {
  let here: Place | null = null;
  const byKey = new Map<string, Place>();

  const remember = (key: string, place: Place) => {
    byKey.delete(key);
    byKey.set(key, place);
    if (byKey.size > KEYS_KEPT) byKey.delete(byKey.keys().next().value as string);
  };
  /** The page shown now and the pages it was opened from, nearest first. */
  const trail = () => {
    const steps: Place[] = [];
    for (let step = here; step && steps.length < STEPS_KEPT; step = step.from) steps.push(step);
    return steps;
  };

  /** The place an arrival comes back to, if it does. */
  const known = ({ key, path, search, type, fresh }: Arrival) => {
    const place = type === "POP" ? byKey.get(key) : fresh ? undefined : trail().find((step) => step.url === `${path}${search}`);
    return place?.path === path ? place : undefined;
  };

  return {
    here: () => here,

    /** What the page being drawn kept, before or after its arrival is recorded. */
    keptFor: (arrival: Arrival) => (here?.path === arrival.path ? here : known(arrival))?.kept,

    /** Records the page now shown, and says whether the reader came back to it. */
    arrive(arrival: Arrival): { place: Place; back: boolean } {
      const { key, path, search, type, fresh } = arrival;
      const url = `${path}${search}`;
      if (here && here.path === path) {
        // Another filter or page number on the same page.
        here.url = url;
        remember(key, here);
        return { place: here, back: false };
      }
      const place = known(arrival);
      if (place) {
        place.url = url;
        here = place;
        remember(key, place);
        return { place, back: true };
      }
      const from: Place | null = fresh || type === "POP" ? null : type === "REPLACE" ? here?.from ?? null : here;
      here = { path, url, top: 0, tableTop: 0, row: null, kept: new Map(), records: [], from };
      remember(key, here);
      return { place: here, back: false };
    },

    /** A list's address as the reader left it, filters and page included, when
     * the page shown now was opened from it; else the address given. */
    addressOf(address: string): string {
      const path = address.split("?")[0];
      return trail().find((step) => step.path === path)?.url ?? address;
    },

    /** The records above and below this one in the list it was opened from. */
    stepsFrom(path: string): { previous?: PlaceRecord; next?: PlaceRecord } | null {
      const records = trail().find((step) => step.records.some((record) => record.path === path))?.records;
      if (!records || records.length < 2) return null;
      const at = records.findIndex((record) => record.path === path);
      return { previous: records[at - 1], next: records[at + 1] };
    },

    /** Back on the list, the record last looked at is the one to find. */
    stepTo(record: PlaceRecord) {
      const list = trail().find((step) => step.records.includes(record));
      if (list) list.row = { name: record.name, index: record.index };
    },

    clear() {
      here = null;
      byKey.clear();
    },
  };
}
