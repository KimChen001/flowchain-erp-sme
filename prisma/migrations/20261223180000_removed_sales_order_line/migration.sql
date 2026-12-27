-- Changes to a confirmed sales order (decision OC7,
-- docs/order-changes-history-reverse-design.md §2.3). A line taken off the
-- order stays in the table with quantity 0, because released reservations
-- still point to it. Only a line marked as removed may be 0; every other line
-- keeps the rule it had. Existing rows already meet the new rule.
ALTER TABLE "SalesOrderLine" DROP CONSTRAINT "SalesOrderLine_quantity_check";
ALTER TABLE "SalesOrderLine" ADD CONSTRAINT "SalesOrderLine_quantity_check" CHECK (
  ("orderedQuantity" > 0 OR ("orderedQuantity" = 0 AND ("metadata" ->> 'removedAt') IS NOT NULL))
  AND "reservedQuantity" >= 0
  AND "fulfilledQuantity" >= 0
  AND "reservedQuantity" + "fulfilledQuantity" <= "orderedQuantity"
);
