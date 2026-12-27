// Fired on window once an order was changed outside its own page (the
// assistant's order change card), so an open order reads itself again.
export const ORDER_CHANGED_EVENT = "flowchain:order-changed";
// The same for an RFQ awarded or ordered in the assistant.
export const RFQ_CHANGED_EVENT = "flowchain:rfq-changed";
