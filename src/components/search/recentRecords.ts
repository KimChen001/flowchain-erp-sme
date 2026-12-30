import { useEffect } from "react";
import { readRecents, withRecent, type RecentRecord } from "./searchEntries";

// The records a person opened last, kept in this browser for that person only
// and forgotten when they sign out: they name customers and orders.
const keyFor = (userId: string) => `flowchain:recent-records:${userId}`;

export function recentRecords(userId: string): RecentRecord[] {
  try { return readRecents(localStorage.getItem(keyFor(userId))); } catch { return []; }
}

export function forgetRecentRecords() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith("flowchain:recent-records:")) localStorage.removeItem(key);
  } catch { /* optional */ }
}

/** Remembers the open record once its page has said its name. */
export function useRememberRecord(userId: string, routeId: string | null, path: string, label: string | null) {
  useEffect(() => {
    if (!userId || !routeId || !label) return;
    try { localStorage.setItem(keyFor(userId), JSON.stringify(withRecent(recentRecords(userId), { path, label, routeId }))); } catch { /* optional */ }
  }, [userId, routeId, path, label]);
}
