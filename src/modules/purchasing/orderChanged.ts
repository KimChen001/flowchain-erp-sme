// Fired on window once an order was changed outside its own page (the
// assistant's order change card), so an open order reads itself again.
export const ORDER_CHANGED_EVENT = "flowchain:order-changed";
// The same for an RFQ awarded or ordered in the assistant.
export const RFQ_CHANGED_EVENT = "flowchain:rfq-changed";
// Any step taken in an assistant card (a request created, approved or turned
// down, an order made): Today and an open order read themselves again
// (2026-12-31: Today still said 2 were waiting after both were decided).
export const WORK_CHANGED_EVENT = "flowchain:work-changed";
