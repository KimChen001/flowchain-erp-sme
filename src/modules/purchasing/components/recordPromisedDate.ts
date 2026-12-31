// What a link to an order carries to open its promised-date form at once
// (Today's overdue orders, and the follow-up on the order's own page). Router state, not the address: a reload or a
// shared link opens the plain page.
export const RECORD_PROMISED_DATE = { recordPromisedDate: true };
export const asksForPromisedDate = (state: unknown) => Boolean((state as { recordPromisedDate?: boolean } | null)?.recordPromisedDate);
