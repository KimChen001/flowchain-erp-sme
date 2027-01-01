// What a counted quantity does to a stock record: the difference, worked out
// for the person, and why it cannot be recorded. Quantities are decimal
// strings with up to four decimals, as stock is kept. No imports, so tests run
// it under Node (server/domain/stock-count-change.test.mjs).

const TYPED = /^\d{1,14}(?:\.\d{1,4})?$/;

function units(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{0,4})\d*)?$/.exec(String(value).trim());
  if (!match) return 0n;
  const size = BigInt(match[2]) * 10000n + BigInt((match[3] || "").padEnd(4, "0"));
  return match[1] ? -size : size;
}
const text = (size: bigint) => `${size / 10000n}.${String(size % 10000n).padStart(4, "0")}`;

export type CountChange =
  | { state: "empty" | "invalid" | "same" | "below_reserved" }
  | { state: "fewer" | "more"; difference: string };

export function countChange(recorded: string, typed: string, reserved: string): CountChange {
  const counted = typed.trim();
  if (!counted) return { state: "empty" };
  if (!TYPED.test(counted)) return { state: "invalid" };
  const difference = units(counted) - units(recorded);
  if (difference === 0n) return { state: "same" };
  if (units(counted) < units(reserved)) return { state: "below_reserved" };
  return difference < 0n ? { state: "fewer", difference: text(-difference) } : { state: "more", difference: text(difference) };
}

// The reasons that can explain a difference that way: nothing is damaged into
// being more, or found into being fewer.
export const COUNT_REASONS = {
  fewer: ["shrinkage", "damage", "data_correction", "other"],
  more: ["found_stock", "data_correction", "other"],
} as const;
