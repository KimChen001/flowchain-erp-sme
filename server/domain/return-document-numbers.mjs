import { allocateDocumentNumber } from "./document-numbering.mjs";

// The number of a return request, an authorization or an execution: the
// workspace's next one (RR-, RA- or RP-YYYYMM-NNNN), assigned when the record
// is created. The pages never ask for it; a number the caller gives is kept.
const RECORDS = Object.freeze({
  return_request: ["returnRequest", "requestNumber"],
  return_authorization: ["returnAuthorization", "authorizationNumber"],
  return_posting: ["returnPostingDocument", "postingNumber"],
});

export async function returnDocumentNumber(tx, { tenantId, documentType, given, at }) {
  const named = String(given ?? "").trim();
  if (named) return named;
  const [model, field] = RECORDS[documentType];
  return allocateDocumentNumber(tx, {
    tenantId,
    documentType,
    at,
    isTaken: async (number) =>
      Boolean(await tx[model].findFirst({ where: { tenantId, [field]: number }, select: { id: true } })),
  });
}
