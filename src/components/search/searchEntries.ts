// What the search panel lists besides the server's records: the pages this
// person may open, and the records they opened last. Import-free, so the unit
// tests read it as it is.

// words: the page's name in both interface languages, so either finds it.
export type SearchPage = { id: string; path: string; label: string; section: string; words: string };
export type RecentRecord = { path: string; label: string; routeId: string };

export const RECENT_LIMIT = 8;
const PAGE_LIMIT = 4;

const plain = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
const hasChinese = (value: string) => /[㐀-鿿]/.test(value);

// One Chinese character says enough to look for; a single letter does not.
export const longEnough = (query: string) => query.trim().length >= (hasChinese(query) ? 1 : 2);

// Pages whose name has every word of the query, best first: a name that
// starts with it, then one that has it, then one whose words are all there.
export function pageMatches(pages: SearchPage[], query: string, limit = PAGE_LIMIT): SearchPage[] {
  const wanted = plain(query);
  if (!longEnough(wanted)) return [];
  const words = wanted.split(" ");
  const rank = (page: SearchPage) => {
    const label = plain(page.label);
    if (label === wanted) return 0;
    if (label.startsWith(wanted)) return 1;
    if (label.includes(wanted)) return 2;
    const all = plain(page.words);
    return words.every((word) => all.includes(word)) ? 3 : -1;
  };
  return pages
    .map((page, order) => ({ page, order, rank: rank(page) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .slice(0, limit)
    .map((entry) => entry.page);
}

// The record just opened goes first, once.
export function withRecent(records: RecentRecord[], opened: RecentRecord, limit = RECENT_LIMIT): RecentRecord[] {
  return [opened, ...records.filter((record) => record.path !== opened.path)].slice(0, limit);
}

// What the browser kept, which may be from an older version or damaged.
export function readRecents(stored: string | null): RecentRecord[] {
  try {
    const list = JSON.parse(stored || "[]");
    if (!Array.isArray(list)) return [];
    return list
      .filter((entry) => typeof entry?.path === "string" && entry.path.startsWith("/app/") && typeof entry.label === "string" && entry.label && typeof entry.routeId === "string")
      .map(({ path, label, routeId }) => ({ path, label, routeId }))
      .slice(0, RECENT_LIMIT);
  } catch {
    return [];
  }
}
