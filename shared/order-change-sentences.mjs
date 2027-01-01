// A recorded change to an order as short sentences, one per line changed: on
// the order's page, its printed document and the email to the supplier.
export function changeSentences(changes, { english, quantity, money, day }) {
  const say = (en, zh) => (english ? en : zh);
  const item = (line) => line.sku || line.itemName || "—";
  const sentence = (parts) => parts.join(say("; ", "；"));
  return [
    ...changes.lines.map((line) => {
      const price = line.unitPrice;
      return { key: line.purchaseOrderLineId, lineId: line.purchaseOrderLineId, item: item(line), text: sentence([
        ...(line.quantity.from !== line.quantity.to ? [say(`quantity ${quantity(line.quantity.from, null)} → ${quantity(line.quantity.to, line.unit)}`, `数量 ${quantity(line.quantity.from, null)} → ${quantity(line.quantity.to, line.unit)}`)] : []),
        // Prices hidden from this reader: the change is named without them.
        ...(price === null ? (line.quantity.from === line.quantity.to ? [say("unit price changed", "单价已修改")] : []) : price.from !== price.to ? [say(`unit price ${price.from === null ? "—" : money(price.from)} → ${money(price.to || "0")}`, `单价 ${price.from === null ? "—" : money(price.from)} → ${money(price.to || "0")}`)] : []),
      ]) };
    }),
    ...changes.added.map((line) => ({ key: line.purchaseOrderLineId, lineId: line.purchaseOrderLineId, item: item(line), text: [
      say(`new line, ${quantity(line.quantity, line.unit)}`, `新增一行，${quantity(line.quantity, line.unit)}`),
      ...(line.unitPrice === null ? [] : [say(` at ${money(line.unitPrice)}`, `，单价 ${money(line.unitPrice)}`)]),
      ...(line.promisedDate ? [say(`, expected ${day(line.promisedDate)}`, `，预计 ${day(line.promisedDate)} 到货`)] : []),
    ].join("") })),
    ...changes.removed.map((line) => ({ key: line.purchaseOrderLineId, lineId: line.purchaseOrderLineId, item: item(line), text: say(`removed (was ${quantity(line.quantity, line.unit)})`, `已移除（原 ${quantity(line.quantity, line.unit)}）`) })),
    ...(changes.warehouse ? [{ key: "warehouse", lineId: null, item: say("Warehouse", "收货仓库"), text: `${changes.warehouse.from?.name || changes.warehouse.from?.id || "—"} → ${changes.warehouse.to.name || changes.warehouse.to.id}` }] : []),
  ];
}
