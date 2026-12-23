-- Credits without a return (decision RV2,
-- docs/order-changes-history-reverse-design.md section 4.4). A credit names
-- either the posted return it is based on, as every existing one does, or the
-- reason it is given for. Existing rows keep their return and get no reason.

-- AlterTable
ALTER TABLE "SupplierCreditMemo"
  ALTER COLUMN "returnPostingId" DROP NOT NULL,
  ADD COLUMN "reasonCode" TEXT,
  ADD COLUMN "reasonNote" TEXT,
  ADD CONSTRAINT "SupplierCreditMemo_basis_check"
    CHECK (("returnPostingId" IS NULL) <> ("reasonCode" IS NULL));

-- AlterTable
ALTER TABLE "CustomerCreditNote"
  ALTER COLUMN "returnPostingId" DROP NOT NULL,
  ADD COLUMN "reasonCode" TEXT,
  ADD COLUMN "reasonNote" TEXT,
  ADD CONSTRAINT "CustomerCreditNote_basis_check"
    CHECK (("returnPostingId" IS NULL) <> ("reasonCode" IS NULL));

-- A line credited as an amount (pricingSource 'amount') takes money off and
-- names no return line. It has no quantity, or the quantity left on a line
-- credited in full, whose amount is then what is left and not quantity x price.
ALTER TABLE "SupplierCreditMemoLine"
  ALTER COLUMN "returnPostingLineId" DROP NOT NULL,
  DROP CONSTRAINT "SupplierCreditMemoLine_values_check",
  DROP CONSTRAINT "SupplierCreditMemoLine_pricing_source_check",
  ADD CONSTRAINT "SupplierCreditMemoLine_values_check"
    CHECK (
      ("quantity" > 0 OR ("quantity" = 0 AND "pricingSource" = 'amount')) AND
      "unitPrice" >= 0 AND "lineAmount" >= 0 AND "enteredTaxAmount" >= 0 AND "totalAmount" >= 0
    ),
  ADD CONSTRAINT "SupplierCreditMemoLine_pricing_source_check"
    CHECK ("pricingSource" IN ('original_invoice', 'manual_reviewed', 'amount'));

ALTER TABLE "CustomerCreditNoteLine"
  ALTER COLUMN "returnPostingLineId" DROP NOT NULL,
  DROP CONSTRAINT "CustomerCreditNoteLine_values_check",
  DROP CONSTRAINT "CustomerCreditNoteLine_pricing_source_check",
  ADD CONSTRAINT "CustomerCreditNoteLine_values_check"
    CHECK (
      ("quantity" > 0 OR ("quantity" = 0 AND "pricingSource" = 'amount')) AND
      "unitPrice" >= 0 AND "lineAmount" >= 0 AND
      ("pricingSource" = 'amount' OR "lineAmount" = round("quantity" * "unitPrice", 4)) AND
      "enteredTaxAmount" >= 0 AND
      "totalAmount" = "lineAmount" + "enteredTaxAmount"
    ),
  ADD CONSTRAINT "CustomerCreditNoteLine_pricing_source_check"
    CHECK ("pricingSource" IN ('original_invoice', 'manual_reviewed', 'amount'));

-- One line per invoice line on a credit without a return: the existing unique
-- key does not compare rows whose return line is empty.
CREATE UNIQUE INDEX "SupplierCreditMemoLine_memo_invoice_key"
  ON "SupplierCreditMemoLine"("supplierCreditMemoId", "supplierInvoiceLineId")
  WHERE "returnPostingLineId" IS NULL;
CREATE UNIQUE INDEX "CustomerCreditNoteLine_note_invoice_key"
  ON "CustomerCreditNoteLine"("customerCreditNoteId", "customerInvoiceLineId")
  WHERE "returnPostingLineId" IS NULL;
