// Why what was left of a sales order was closed, as [English, Chinese]. The
// codes and the English are the server's (SALES_ORDER_CLOSE_REASONS in
// server/domain/sales-order-close.mjs); a record stores the code, or in a
// summary the English followed by the note a person typed.
export const SALES_ORDER_CLOSE_REASONS: Record<string, [string, string]> = {
  customer_cancelled: ["Customer cancelled the rest", "客户取消剩余数量"],
  cannot_supply: ["Cannot supply the rest", "剩余数量无法供货"],
  substituted: ["Substituted with another item", "已用其他物料替代"],
  other: ["Other", "其他"],
};

// "Cannot supply the rest: note" with the reason in the interface language;
// the note stays as typed.
export function closeReasonInLanguage(recorded: string, language: string): string {
  if (language === "en-US") return recorded;
  const pair = Object.values(SALES_ORDER_CLOSE_REASONS).find(([english]) => recorded === english || recorded.startsWith(`${english}: `));
  if (!pair) return recorded;
  const note = recorded.slice(pair[0].length + 2);
  return note ? `${pair[1]}：${note}` : pair[1];
}
