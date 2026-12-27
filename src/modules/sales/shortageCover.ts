// What can fill a short order line, in a few words: stock first, then the
// purchase orders bringing the item, then what nobody has ordered
// (GET /api/sales-demand/orders/:id/cover, server/domain/sales-order-cover.mjs).
// Import-free, so the unit tests read it as it is.

export type CoverOrder = { id: string; number: string; quantity: number; dueDay: string | null; late: boolean; approved: boolean };
export type LineCover = {
  lineId: string;
  short: number;
  // null: the reader may not see it.
  stock: number | null;
  orders: CoverOrder[] | null;
  uncovered: number | null;
  otherUnit?: boolean;
};
export type OrderCover = { orderId: string; stockScope: "all" | "reader"; canReserve: boolean; lines: LineCover[] };

// A piece of the sentence; a purchase order's number is a link between its words.
export type CoverPart = { key: string; before: string; order?: { id: string; number: string }; after: string };

type Words = { language: string; stockScope: "all" | "reader"; quantity: (value: number) => string; day: (value: string) => string };

const NAMED_ORDERS = 2;

export function coverParts(line: LineCover, { language, stockScope, quantity, day }: Words): CoverPart[] {
  if (line.otherUnit) return [];
  const say = (en: string, zh: string) => (language === "zh-CN" ? zh : en);
  const words = (key: string, value: string): CoverPart => ({ key, before: value, after: "" });
  const orders = line.orders || [];
  const mine = stockScope === "reader";
  if (!line.stock && !orders.length) {
    if (line.stock === null) return line.orders ? [words("none", say("None on order", "无在途采购"))] : [];
    const none = mine ? say("None in your warehouses", "你的仓库无现货") : say("None in stock", "无现货");
    return [words("none", line.orders ? say(`${none}, none on order`, `${none}，无在途采购`) : none)];
  }
  const parts: CoverPart[] = [];
  if (line.stock) {
    parts.push(words("stock", line.stock >= line.short
      ? say("In stock", "有现货")
      : say(`${quantity(line.stock)} in stock`, `现货 ${quantity(line.stock)}`)));
  }
  // One order that brings the whole shortage needs no quantity beside it.
  const whole = orders.length === 1 && orders[0].quantity >= line.short;
  for (const order of orders.slice(0, NAMED_ORDERS)) {
    const due = order.dueDay ? day(order.dueDay) : "";
    const some = whole ? "" : quantity(order.quantity);
    const when = !order.approved
      ? say(", not approved yet", some ? ` 的 ${some} 尚未批准` : " 尚未批准")
      : !due
        ? say(", no date yet", some ? ` 的 ${some} 未定交期` : " 未定交期")
        : order.late
          ? say(` was due ${due}`, ` 原定 ${due} 到${some && ` ${some}`}，未到货`)
          : say(` due ${due}`, ` 预计 ${due} 到${some && ` ${some}`}`);
    parts.push({ key: order.id, before: some && say(`${some} on `, ""), order: { id: order.id, number: order.number }, after: when });
  }
  const more = orders.length - NAMED_ORDERS;
  if (more > 0) parts.push(words("more", say(`${more} more ${more === 1 ? "order" : "orders"}`, `另有 ${more} 张采购单`)));
  if (line.uncovered) parts.push(words("uncovered", say(`${quantity(line.uncovered)} not on order`, `${quantity(line.uncovered)} 未采购`)));
  return parts;
}

// Something is still to be ordered, or the reader cannot tell.
export const needsOrdering = (cover: OrderCover | null) =>
  !cover || cover.lines.some((line) => line.uncovered === null || line.uncovered > 0);
