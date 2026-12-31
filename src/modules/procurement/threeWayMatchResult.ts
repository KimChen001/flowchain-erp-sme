import { statusToneOf } from "../../components/ui/statusTones.ts";

export type MatchResult = "matched" | "pending" | "variance";

// A three-way match read as one of three results, from its match status (a
// code, or the Chinese label older rows and the database read carry). The
// list's cards and its result filter both use this, so a card's count is the
// rows its link lists (design audit A6).
// - Matched: amounts agree, matched within the workspace's tolerance, or every
//   difference approved ("variance_approved", which the read model also says
//   of an invoice approved before that status was stored). Since design audit
//   B2 a match inside the tolerance keeps its small variance on record.
// - Variances: an exception not yet cleared.
// - Pending: anything else, waiting for a receipt or a review.
// The variance amount alone never decides it: the list shows the amount.
export function matchResultOf(row: { matchStatus?: string | null; status?: string | null }): MatchResult {
  if (row.matchStatus === "variance_approved" || row.status === "variance_approved") return "matched";
  const tone = statusToneOf(row.matchStatus || row.status);
  if (tone === "danger") return "variance";
  return tone === "success" ? "matched" : "pending";
}

// One invoice line of a match, as far as its reason needs it.
export type MatchReasonLine = {
  sku?: string | null;
  itemName?: string | null;
  poUnitPrice?: number | null;
  invoiceUnitPrice?: number | null;
  quantityVariance?: number | null;
  status?: string | null;
};

const PRICES = ["Billed at {billed}, ordered at {ordered}", "开票单价 {billed}，订单单价 {ordered}"] as const;
// [English, Chinese], for one line and for several.
const REASONS = {
  price: [["1 line not at the order price", "1 行单价与订单不同"], ["{count} lines not at the order price", "{count} 行单价与订单不同"]],
  quantity: [["Billed for {over} more than received", "开票比收货多 {over}"], ["{count} lines billed for more than received", "{count} 行开票多于收货"]],
  amount: [["1 line's amount differs from the order", "1 行金额与订单不同"], ["{count} lines' amounts differ from the order", "{count} 行金额与订单不同"]],
  notOrdered: [["1 line not on the order", "1 行不在订单上"], ["{count} lines not on the order", "{count} 行不在订单上"]],
} as const;

// Why a match does not agree, in the fewest words its lines allow: the two
// prices, or how much more was billed than received, and the item when only
// one line differs; how many lines otherwise. Empty when the lines agree or
// are not recorded. The match list and the match page both say it.
export function matchReason(lines: readonly MatchReasonLine[] | null | undefined, { language, money, quantity }: {
  language: string;
  money: (value: number) => string;
  quantity: (value: number) => string;
}) {
  const differing = (lines || []).filter((line) => line.status && line.status !== "matched");
  const fill = (pair: readonly [string, string], values: Record<string, string>) =>
    Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, () => value), pair[language === "en-US" ? 0 : 1]);
  const say = (kind: keyof typeof REASONS, count: number, values: Record<string, string> = {}) =>
    fill(REASONS[kind][count === 1 ? 0 : 1], { count: String(count), ...values });
  const of = (...statuses: string[]) => differing.filter((line) => statuses.includes(line.status || ""));
  const parts: string[] = [];
  const priced = of("price_variance", "price_and_quantity_variance");
  if (priced.length) {
    const [{ invoiceUnitPrice, poUnitPrice }] = priced;
    const [billed, ordered] = [invoiceUnitPrice, poUnitPrice].map((value) => (typeof value === "number" ? money(value) : ""));
    // Prices the role cannot see, or that read the same once rounded, are not set side by side.
    parts.push(priced.length === 1 && billed && ordered && billed !== ordered ? fill(PRICES, { billed, ordered }) : say("price", priced.length));
  }
  const over = of("quantity_variance", "price_and_quantity_variance");
  if (over.length) parts.push(say("quantity", over.length, { over: quantity(Number(over[0].quantityVariance || 0)) }));
  const amounts = of("amount_variance");
  if (amounts.length) parts.push(say("amount", amounts.length));
  const notOrdered = of("po_line_unavailable");
  if (notOrdered.length) parts.push(say("notOrdered", notOrdered.length));
  const item = differing.length === 1 ? differing[0].itemName || differing[0].sku : "";
  return [...parts, item].filter(Boolean).join(" · ");
}
