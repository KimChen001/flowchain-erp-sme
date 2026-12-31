// When a purchase request is late: goods it asks for were needed before the
// workspace's today and no purchase order has been made yet. One rule for the
// request list, the request's page, the purchasing workbench and Today. Pure,
// so server/domain/request-late.test.mjs can run it.

// Waiting for approval, or approved and not ordered (also while it is out for
// quotes). A draft has not been asked for yet; an ordered, rejected, withdrawn
// or cancelled request waits for nothing.
const WAITING_STATUSES = new Set(['submitted', 'approved'])
const calendarDay = (value) => {
  const day = String(value instanceof Date ? value.toISOString() : value || '').slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : ''
}

// The earliest day one of its lines is needed, else the request's own day; ""
// when none is recorded.
export function requestNeedBy(request) {
  const lineDays = (Array.isArray(request?.lines) ? request.lines : []).map((line) => calendarDay(line?.needByDate)).filter(Boolean).sort()
  return lineDays[0] || calendarDay(request?.requiredDate) || calendarDay(request?.defaultNeedByDate)
}

// Whole days past that day, 0 when it is today or later, or nothing is waited for.
export function requestDaysLate(request, today) {
  const needBy = requestNeedBy(request)
  if (!today || !needBy || !WAITING_STATUSES.has(String(request?.status || ''))) return 0
  return Math.max(0, Math.round((Date.parse(`${calendarDay(today)}T00:00:00Z`) - Date.parse(`${needBy}T00:00:00Z`)) / 86_400_000) || 0)
}
