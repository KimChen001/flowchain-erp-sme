// The status filter of the sales order list, as a database filter. The list
// shows each order one status worked out from the three it stores
// (src/modules/sales/salesOrderStatus.ts); these are the same rules, so
// choosing a status lists exactly the orders that show it.
//
// Two values stand for several statuses: `to_fulfill` (confirmed, nothing
// shipped yet: the card above the list) and `unshipped` (confirmed with
// something still to ship: what Today and the sales report open).
const confirmed = (rest) => ({ workflowStatus: 'confirmed', ...rest })
const notShippedInFull = { fulfillmentStatus: { not: 'fully_fulfilled' } }

const WHERE = Object.freeze({
  draft: { workflowStatus: 'draft' },
  to_fulfill: confirmed({ fulfillmentStatus: 'not_fulfilled' }),
  confirmed: confirmed({ fulfillmentStatus: 'not_fulfilled', reservationStatus: 'not_reserved' }),
  partially_reserved: confirmed({ fulfillmentStatus: 'not_fulfilled', reservationStatus: 'partially_reserved' }),
  ready_to_ship: confirmed({ fulfillmentStatus: 'not_fulfilled', reservationStatus: 'fully_reserved' }),
  partially_fulfilled: confirmed({ fulfillmentStatus: 'partially_fulfilled' }),
  fully_fulfilled: { workflowStatus: { notIn: ['draft', 'cancelled'] }, fulfillmentStatus: 'fully_fulfilled' },
  on_hold: { workflowStatus: 'on_hold', ...notShippedInFull },
  closed: { workflowStatus: 'closed', ...notShippedInFull },
  cancelled: { workflowStatus: 'cancelled' },
  unshipped: confirmed(notShippedInFull),
})

// Null for no status, or for one the list does not have.
export const salesOrderStageWhere = (status) => (Object.hasOwn(WHERE, status) ? WHERE[status] : null)
