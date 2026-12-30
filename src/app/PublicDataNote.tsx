import type { ReactNode } from "react";
import { Modal } from "../components/ui";
import { useI18n } from "../i18n/I18n";

// The note of a local workspace seeded from public data
// (docs/public-data-workspaces.md), as /api/dev/local-status returns it
// (server/domain/public-data-note.mjs). Dates are calendar days (YYYY-MM-DD).
export type PublicDataNote = {
  dataset: "m5" | "uci";
  sourceWindow: { first: string; last: string };
  window: { first: string; last: string };
  shiftDays: number;
  counts: Partial<Record<"items" | "suppliers" | "customers" | "salesOrders" | "salesOrderLines" | "purchaseOrders" | "openPurchaseOrders" | "customerInvoices" | "supplierInvoices" | "cancellations" | "rfqs", number>>;
  assumptions: Partial<Record<"leadTimeDays" | "reviewDays" | "holdingRatePercent" | "shortageToHolding" | "paymentTermsDays" | "purchasePricePercent" | "calibrationDays", number>> & {
    // UCI: the rules the supplier invoices and their payments follow.
    supplierInvoices?: Partial<Record<SupplierInvoiceRule, number>>;
  };
  citation: string | null;
  licence: string | null;
  url: string | null;
  sceneSuppliers: string[];
};

type SupplierInvoiceRule = "delayDays" | "priceAbovePercent" | "priceAboveFrom" | "priceAboveTo" | "shortDeliveryPercent" | "shortByPercent" | "beforeReceiptPercent" | "beforeReceiptFrom" | "beforeReceiptTo" | "resolveFrom" | "resolveTo" | "unpaidPercent" | "unpaidWithinDays";

// The seed's supplier invoice rules (PUBLIC_DATA_SUPPLIER_INVOICE_RULES in
// scripts/public-data/plan.mjs), for any rule a note leaves out. A workspace
// seeded before 2026-11-12 has no supplier invoices and shows no rules.
const SUPPLIER_INVOICE_RULES: Record<SupplierInvoiceRule, number> = {
  delayDays: 5, priceAbovePercent: 5, priceAboveFrom: 2, priceAboveTo: 5, shortDeliveryPercent: 3, shortByPercent: 5,
  beforeReceiptPercent: 2, beforeReceiptFrom: 1, beforeReceiptTo: 3, resolveFrom: 3, resolveTo: 14, unpaidPercent: 10, unpaidWithinDays: 60,
};

// The calibration period of a note that does not say (calibrationDays in
// PUBLIC_DATA_WORKSPACE_ASSUMPTIONS, scripts/public-data/plan.mjs), and the
// supplier tier rule (PUBLIC_DATA_TIER_RULES there); the note does not carry
// the tier rule.
const CALIBRATION_DAYS = 90;
const TIER_RULES = { daysBefore: 40, tier1Percent: 70, tier2Percent: 90 };
const SATURDAY = 6;

// One group of the details: a short heading over a list.
function NoteGroup({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <div data-testid={testId}>
      <p className="font-semibold text-slate-800">{title}</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">{children}</ul>
    </div>
  );
}

// What the workspace's data is and what is assumed, opened from the header's
// "Public data" on any page. It used to stand in a blue box above Today too,
// saying a second time what the header says (owner 12/29: one mark is enough).
export function PublicDataNoteDialog({ note, open, onClose }: { note: PublicDataNote; open: boolean; onClose: () => void }) {
  const { t, formatNumber, language } = useI18n();
  if (!open) return null;
  const leadTimeDays = note.assumptions.leadTimeDays ?? 14;
  const reviewDays = note.assumptions.reviewDays ?? 7;
  // A workspace seeded before purchase prices were a share of the selling
  // price says nothing of a percent: its purchase prices are the selling prices.
  const purchasePricePercent = note.assumptions.purchasePricePercent ?? 100;
  const supplierInvoices = note.assumptions.supplierInvoices ? { ...SUPPLIER_INVOICE_RULES, ...note.assumptions.supplierInvoices } : null;
  const paymentTermsDays = note.assumptions.paymentTermsDays ?? 30;
  const last = note.window.last;
  // Sentences side by side: a space in English, none after a Chinese full stop.
  const join = (...parts: string[]) => parts.filter(Boolean).join(language === "en-US" ? " " : "");
  // The seed's stock rules (thresholdsAsOf and simulatePurchasing in
  // scripts/public-data/plan.mjs): the reorder list's own suggestion over
  // lead time + review days, the app's order-up-to default, from the days
  // before each review; the calibration period for the start.
  const cover = leadTimeDays + reviewDays;
  const calibrationDays = note.assumptions.calibrationDays ?? CALIBRATION_DAYS;
  const stockRules = { leadTimeDays, reviewDays, cover, last, calibrationDays };
  // Dates move by whole days, so weekdays move by shiftDays mod 7.
  const weekdayShift = ((note.shiftDays % 7) + 7) % 7;
  const weekdays = weekdayShift === 0
    ? t("publicData.weekdaysKept")
    : t("publicData.weekdays", { weekday: t("publicData.weekdayNames").split("|")[(SATURDAY + weekdayShift) % 7] ?? "" });
  const purchasePrice = purchasePricePercent === 100
    ? t("publicData.purchasePriceSame")
    : t(note.dataset === "m5" ? "publicData.m5PurchasePrice" : "publicData.uciPurchasePrice", { percent: purchasePricePercent });
  const summary = note.dataset === "m5"
    ? t("publicData.m5Summary", { sourceFirst: note.sourceWindow.first, sourceLast: note.sourceWindow.last, shiftDays: formatNumber(note.shiftDays), last: note.window.last, items: formatNumber(note.counts.items ?? 0) })
    : t("publicData.uciSummary", { sourceFirst: note.sourceWindow.first, sourceLast: note.sourceWindow.last, shiftDays: formatNumber(note.shiftDays), last: note.window.last, items: formatNumber(note.counts.items ?? 0), customers: formatNumber(note.counts.customers ?? 0) });
  return (
    <Modal open onClose={onClose} title={t("publicData.title")} width={680}>
      <div className="space-y-4 text-sm leading-6 text-slate-600" data-testid="public-data-note">
        <p data-testid="public-data-note-summary">{summary}</p>
        {/* Grouped so a reader finds what is assumed without reading
            it all (design audit B7: L14, L7-15, L7-23, L3-15, L3-16). */}
        <NoteGroup title={t("publicData.groupData")} testId="public-data-note-data">
          <li>{t(note.dataset === "m5" ? "publicData.m5Items" : "publicData.uciItems")}</li>
          <li data-testid="public-data-note-weekdays">{weekdays}</li>
          <li>{t("publicData.dates")}</li>
          {note.dataset === "uci" && <li data-testid="public-data-note-open-sales">{t("publicData.uciOpenSales")}</li>}
        </NoteGroup>
        <NoteGroup title={t("publicData.groupStock")} testId="public-data-note-stock">
          <li>{t(note.dataset === "m5" ? "publicData.m5Suppliers" : "publicData.uciSuppliers")}</li>
          <li data-testid="public-data-note-tiers">{t("publicData.tiers", TIER_RULES)}</li>
          <li>{join(t("publicData.deliveries", stockRules), note.dataset === "uci" ? t("publicData.deliveriesExceptions") : "")}</li>
          <li>{join(t("publicData.thresholds", stockRules), t("publicData.belowSuggestion"))}</li>
          <li>{t("publicData.lookAhead", stockRules)}</li>
          <li>{t("publicData.history", stockRules)}</li>
          <li data-testid="public-data-note-requests">{t("publicData.requests")}</li>
          {/* A workspace seeded before the RFQs (2026-12) has none. */}
          {(note.counts.rfqs ?? 0) > 0 && <li data-testid="public-data-note-rfqs">{t("publicData.rfqs")}</li>}
          <li>{join(t("publicData.reviewDay"), t("publicData.appRule"))}</li>
        </NoteGroup>
        <NoteGroup title={t("publicData.groupMoney")} testId="public-data-note-money">
          <li>{purchasePrice}</li>
          {note.dataset === "m5" && <li data-testid="public-data-note-m5-no-invoices">{t("publicData.m5NoInvoices")}</li>}
          {note.dataset === "uci" && <li data-testid="public-data-note-no-tax">{t("publicData.noTax")}</li>}
          {note.dataset === "uci" && <li>{t("publicData.uciAssumed", { paymentTermsDays, last })}</li>}
          {note.dataset === "uci" && supplierInvoices && (
            <>
              <li data-testid="public-data-note-supplier-invoices">{t("publicData.uciSupplierInvoices", { ...supplierInvoices, paymentTermsDays })}</li>
              <li>{t("publicData.uciSupplierPayments", { ...supplierInvoices, last })}</li>
            </>
          )}
        </NoteGroup>
        {note.sceneSuppliers?.length > 0 && <p>{t("publicData.scene", { suppliers: note.sceneSuppliers.join(", ") })}</p>}
        {note.citation && (
          <p className="break-words">
            {t("publicData.source", { citation: note.citation })}
            {note.licence ? ` ${t("publicData.licence", { licence: note.licence })}` : ""}
            {note.url && (
              <>
                {" "}
                <a href={note.url} target="_blank" rel="noreferrer" className="text-sky-800 underline underline-offset-2">{note.url}</a>
              </>
            )}
          </p>
        )}
      </div>
    </Modal>
  );
}
