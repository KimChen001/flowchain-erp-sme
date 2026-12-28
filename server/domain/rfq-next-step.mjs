// What an RFQ waits for from the buyer, read the same way by Today and the
// assistant. "award" only once there is something to decide: a submitted
// quote (which moves the RFQ to collecting quotes), and either every supplier
// still asked has answered or the reply date has passed. Before that the
// buyer is waiting for suppliers, and there is no step.
//
//   open       a draft: its suppliers are not asked yet
//   award      quotes to compare and choose from
//   order      awarded, its purchase order not made yet
//   no_quotes  the reply date passed with no quote, or no supplier asked is
//              still going to answer
//
// waiting: suppliers asked that have neither quoted nor said no. due and
// today: workspace days (YYYY-MM-DD).
export function rfqNextStep({ status, waiting = 0, due = '', today = '', awarded = false } = {}) {
  if (status === 'draft') return 'open'
  if (status !== 'open' && status !== 'collecting_quotes') return null
  if (awarded) return 'order'
  const answered = !(waiting > 0) || Boolean(due && today && due < today)
  if (!answered) return null
  return status === 'collecting_quotes' ? 'award' : 'no_quotes'
}
