// Who buys or sells on a payment term. Suppliers and customers record the
// term by its code, or by its name in older records.
export type Party = { code: string; name: string; paymentTerms?: string };

const same = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");

export function partiesOnTerm<T extends Party>(term: { code: string; name?: string }, parties: T[]): T[] {
  const names = new Set([same(term.code), same(term.name)].filter(Boolean));
  return parties.filter((party) => names.has(same(party.paymentTerms)));
}
