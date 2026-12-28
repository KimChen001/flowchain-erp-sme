// Where the reader was. Each page visited in this tab is a place: its address
// with the filters and page number, how far it was scrolled, and the row that
// was opened from it. Coming back to a list then shows it as it was left.
// Kept in memory only, so nothing about the records outlives the tab.

export type PlaceRow = { name: string; index: number };
/** `top` is how far the page was scrolled, `tableTop` its long table in its own box. */
export type Place = { path: string; url: string; top: number; tableTop: number; row: PlaceRow | null; from: Place | null };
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

  return {
    here: () => here,

    /** Records the page now shown, and says whether the reader came back to it. */
    arrive({ key, path, search, type, fresh }: Arrival): { place: Place; back: boolean } {
      const url = `${path}${search}`;
      if (here && here.path === path) {
        // Another filter or page number on the same page.
        here.url = url;
        remember(key, here);
        return { place: here, back: false };
      }
      const known = type === "POP" ? byKey.get(key) : fresh ? undefined : trail().find((step) => step.url === url);
      if (known && known.path === path) {
        known.url = url;
        here = known;
        remember(key, known);
        return { place: known, back: true };
      }
      const from: Place | null = fresh || type === "POP" ? null : type === "REPLACE" ? here?.from ?? null : here;
      here = { path, url, top: 0, tableTop: 0, row: null, from };
      remember(key, here);
      return { place: here, back: false };
    },

    /** A list's address as the reader left it, filters and page included, when
     * the page shown now was opened from it; else the address given. */
    addressOf(address: string): string {
      const path = address.split("?")[0];
      return trail().find((step) => step.path === path)?.url ?? address;
    },

    clear() {
      here = null;
      byKey.clear();
    },
  };
}
