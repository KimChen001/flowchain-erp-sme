import { A } from "../../components/ui";
import { useI18n } from "../../i18n/I18n";

// What an RFQ is for: it records supplier quotes so they can be compared, and
// once the award is recorded its purchase order is created from it, at the
// awarded quote's prices (sourcing step 1; design audit A7 said it could not
// be yet). Shown on the RFQ list, detail and comparison pages.
const NOTE = ["An RFQ records supplier quotes so you can compare them. Once you record the award, create the purchase order from the RFQ, at the awarded quote's prices.", "询价单用于记录供应商报价，便于比较。记录授标后，即可由询价单生成采购订单，价格按授标报价。"] as const;

export function RfqNoOrderNote() {
  const { language } = useI18n();
  return (
    <p className="rounded-lg border px-4 py-3 text-xs leading-5" style={{ borderColor: A.border, background: A.gray6, color: A.sub }} data-testid="rfq-no-po-note">
      {NOTE[language === "en-US" ? 0 : 1]}
    </p>
  );
}
