// The props of each answer part, as shared/assistant-protocol.mjs validates
// them. The server builds every value from tool rows; labels are codes the
// parts word through i18n, and business names are shown as recorded.

export type AnswerLanguage = "en-US" | "zh-CN";
export type PartRef = { type: string; id: string; label: string };
export type FlagSpan = { text: string; kind: "number" | "date" | "name" | "record"; reason: string };
export type StatusTone = "danger" | "warning" | "success" | "info" | "neutral";
export type StatusValue = { code: string; tone?: StatusTone };
export type ValueUnit = "count" | "quantity" | "money" | "percent" | "days";
export type AppRoute = { moduleId: string; query?: Record<string, string> };

// A part of an answer as the stream builds it: text grows with each delta and
// carries its flags and the records the server found it names; a UI part
// arrives whole.
// replaced: why the server replaced the text (unbacked_action_claim: a
// sentence that read as an action was left out, or the whole part when the
// text is empty), for the note under it. narration: a short line shown before
// the model read its data, taken back (empty) with no note, or put back.
export type AnswerPart =
  | { id: string; type: "text"; text: string; flags?: FlagSpan[]; refs?: PartRef[]; replaced?: string }
  | { id: string; type: "ui"; component: string; schemaVersion?: number; props: unknown; refs?: PartRef[] };

export type MoneyCell = { amount: number | null; currency: string };
export type TableCell = string | number | null | PartRef | MoneyCell | StatusValue;
export type TableColumnKind = "text" | "number" | "quantity" | "money" | "percent" | "days" | "date" | "status" | "ref";
export type TableProps = {
  title?: string;
  source?: string;
  columns: { code: string; kind: TableColumnKind }[];
  rows: Record<string, TableCell>[];
  total: number;
  more: boolean;
  listRoute?: AppRoute;
};

export type Figure = { code: string; value: number | null; unit: ValueUnit; currency?: string; unitLabel?: string };
export type RecordCardsProps = {
  source?: string;
  emphasis?: "overdue" | "pending" | "info";
  cards: {
    ref: PartRef;
    title?: string;
    status?: StatusValue;
    date?: { kind: "overdue" | "due" | "waiting" | "on"; days?: number; value?: string };
    figures?: Figure[];
  }[];
};

export type ChartProps = {
  source?: string;
  kind: "line" | "bar" | "stacked_bar";
  title?: string;
  x: { code: string; values: string[] };
  series: { code: string; name?: string; values: (number | null)[] }[];
  unit: ValueUnit;
  currency?: string;
  reportRoute?: AppRoute;
};

export type KpiTilesProps = {
  source?: string;
  tiles: { code: string; value: number | null; unit: ValueUnit; currency?: string; hidden?: boolean; route?: AppRoute }[];
};

export type ChoicesProps = { source?: string; promptCode: "pick_item" | "pick_supplier" | "pick_record"; options: PartRef[] };
export type FollowupsProps = { questions: string[] };

// link "new": an active supplier of the workspace the item has not approved
// yet; Create adds it as an approved supplier of the item first. Its lead
// time and price are then the ones the user typed, or null.
export type SupplierLink = "new";
export type ApprovedSupplier = { id: string; name: string; preferred: boolean; leadTimeDays?: number | null; unitPrice?: number | null; currency?: string | null; link?: SupplierLink };
export type PriceValue = { value: number | null; currency: string | null; source: "reference_price" | "masked" | "missing" };
export type PrFormRow = {
  item: { id: string; sku: string; name: string; unit?: string | null };
  onHand?: number | null;
  safetyStock?: number | null;
  reorderPoint?: number | null;
  suggestedQuantity: { value: number | null; source: "user_named" | "user_named_raised_to_moq" | "reorder_gap" | "reorder_gap_raised_to_moq" | "cover_days" | "cover_days_raised_to_moq" | "order_plan" | "none"; minimum?: number | null; requested?: number; coverDays?: number };
  supplier: { id: string; name: string; source: "preferred" | "only_approved" | "user_named"; link?: SupplierLink } | null;
  suppliers?: ApprovedSupplier[];
  needByDate: { value: string; source: "lead_time" | "user_named" | "today"; leadTimeDays?: number | null; shortWeekOf?: string | null };
  orderByDate?: string | null;
  estimatedUnitPrice: PriceValue;
  warehouse?: { id: string; label: string } | null;
  covered: { ref: PartRef } | null;
  checked: boolean;
};
export type PrFormProps = {
  formId: string;
  source?: string;
  suggested: PrFormRow[];
  lines: PrFormRow[];
  canCreate: boolean;
  departmentId?: string;
  // The user may add approved suppliers to items: the form offers the
  // workspace's other active suppliers, priced by default in workspaceCurrency
  // when a supplier records no currency.
  canLinkSuppliers?: boolean;
  workspaceCurrency?: string;
};
// The request a form created, as the procurement routes return it.
// number: the request's document number (shown); id: its internal id (links and calls).
// addedSupplierLinks: the item-supplier links this form created before the
// request, reported with it so the server can say they were added.
export type PrReceipt = { id: string; number?: string; version: number; status: string; addedSupplierLinks?: string[] };

// The first-day checklist (setup_steps), as Today shows it.
export type SetupStepId = "items" | "suppliers" | "customers" | "opening_stock" | "teammates";
export type SetupStep = { id: SetupStepId; done: boolean; count: number; blocked?: "permission" | "unavailable"; route?: AppRoute };
export type SetupStepsProps = {
  source?: string;
  steps: SetupStep[];
  done: number;
  total: number;
  gaps?: { checked: number; unit: number; preferredSupplier: number; thresholds: number };
};

// The setup card (setup_form): rows the user typed or pasted, each value with
// where it came from and what the server found wrong with the row.
export type SetupValueSource = "user_typed" | "not_given" | "generated" | "default";
export type SetupText = { value: string | null; source: SetupValueSource };
export type SetupNumber = { value: number | null; source: SetupValueSource };
export type SetupProblem = { field: string; code: string; blocking: boolean; ref?: PartRef };
export type SetupSupplierRow = {
  key: string;
  name: SetupText;
  code: SetupText;
  contact: SetupText;
  email: SetupText;
  phone: SetupText;
  paymentTerms: { value: string | null; label: string | null; typed: string | null; source: SetupValueSource };
  problems: SetupProblem[];
};
export type SetupItemRow = {
  key: string;
  sku: SetupText;
  name: SetupText;
  unit: SetupText;
  category: SetupText;
  safetyStock: SetupNumber;
  reorderPoint: SetupNumber;
  referencePrice: SetupNumber;
  leadTimeDays: SetupNumber;
  currency: { value: string | null; source: SetupValueSource };
  preferredSupplier: { supplierId: string | null; rowKey: string | null; name: string | null; typed: string | null; source: SetupValueSource };
  problems: SetupProblem[];
};
export type SetupFormProps = {
  formId: string;
  suppliers: SetupSupplierRow[];
  items: SetupItemRow[];
  codeSeed: { prefix: string; next: number; width: number };
  paymentTerms: { code: string; label: string }[];
  supplierOptions: { id: string; name: string; currency?: string | null }[];
  workspaceCurrency: string;
  canCreateSuppliers: boolean;
  canCreateItems: boolean;
};
// The record card (record_actions): a purchase request or purchase order as
// stored, the steps on it the user's role permits (allowed) and those its
// status admits now (actions). The card works out the steps again after each
// click from the shared rules (shared/assistant-record-actions.mjs).
export type RecordActionCode = "submit" | "approve" | "reject" | "create_rfq" | "create_po" | "issue";
export type RecordActionType = "purchase_request" | "purchase_order";
export type ActionRecord = {
  ref: PartRef;
  type: RecordActionType;
  status: string;
  version: number;
  suppliers: string[];
  lines: { sku: string | null; name: string; quantity: number | null; unit: string | null }[];
  lineCount: number;
  amount?: MoneyCell;
  // The day a request needs its items by.
  neededBy?: string;
};
export type RecordPath = { recommendation: "direct_po" | "rfq"; reasons: string[] };
export type RecordActionsProps = {
  cardId: string;
  source?: string;
  record: ActionRecord;
  allowed: RecordActionCode[];
  actions: RecordActionCode[];
  path?: RecordPath;
  poBlocked?: "lines_incomplete";
  // What the user said a rejection is for: the card opens on it.
  reason?: string;
};
// One step on several records of one type, taken together (record_batch).
export type RecordBatchProps = { cardId: string; source?: string; action: RecordActionCode; records: ActionRecord[]; rejectable?: boolean; reason?: string };
// What a card's clicks did: each step taken, with the records it created,
// and the record as it now stands. type and id say which record, for the
// next question's report.
export type RecordActionStep = { actionId: string; action: RecordActionCode; created: PartRef[] };
export type RecordActionReceipt = { type: RecordActionType; id: string; status: string; version: number; steps: RecordActionStep[]; sourced?: boolean };

// The reorder point card (reorder_points): items as stored, each with its
// recorded and suggested reorder point and the value its field starts with.
export type ReorderPointRow = { ref: PartRef; name: string; unit: string | null; version: number; recorded: number | null; suggested: number | null; value: number | null; orderUpTo?: number | null };
export type ReorderPointsProps = { cardId: string; rows: ReorderPointRow[] };
// What the card saved, by item: from and to, and the item's version since.
export type ReorderPointSaved = { id: string; from: number | null; to: number; version: number; actionId: string };
export type ReorderPointsReceipt = { saved: ReorderPointSaved[] };

// The order change card (order_change): what the user asked to change on an
// order. A line without quantity.from is new, one without quantity.to removed.
export type OrderChangeLine = { lineId: string | null; itemId: string | null; sku: string; name: string; unit: string | null; quantity: { from: number | null; to: number | null }; unitPrice: { from: number | null; to: number } | null };
// A purchase order line still to come, and whether the new date moves it.
export type PromisedLine = { lineId: string; sku: string; name: string; from: string | null; moves: boolean };
export type OrderChangeProps = { cardId: string; ref: PartRef; party: string | null; currency: string; lines: OrderChangeLine[]; promisedDate: { from: string | null; to: string; version?: number; lines?: PromisedLine[] } | null; approval: boolean; reason: string | null };
// What the user saved from it: waits when the change needs an approval first.
export type OrderChangeReceipt = { type: "purchase_order" | "sales_order"; id: string; waits: boolean; steps: { actionId: string; action: "change_order" }[]; dates?: { date: string; lines: PromisedLine[] } };
// The receipts of the cards whose steps the server checks by their audit row.
// What a card of several records did: a receipt for each it took the step on.
export type RecordBatchReceipt = { batch: RecordActionReceipt[] };
export type CardReceipt = RecordActionReceipt | OrderChangeReceipt | RecordBatchReceipt;

// The invitation card (rfq_invitations): what an RFQ asks for and the
// suppliers asked who have not quoted.
export type RfqInvitation = {
  title: string | null;
  dueDate: string | null;
  lines: { label: string; quantity: number | null; unit: string | null; needBy: string | null }[];
  // askedAt: when the supplier was asked, once the RFQ is open.
  suppliers: { id: string; name: string; askedAt?: string | null }[];
};
export type RfqInvitationsProps = RfqInvitation & { ref: PartRef };

// The RFQ's card (rfq_actions): the steps this user may take now, those that
// may follow, and the invitation for who has not quoted.
export type RfqStepCode = "open" | "quote" | "award" | "order";
export type RfqActionsProps = { ref: PartRef; steps: RfqStepCode[]; later: RfqStepCode[]; invitation: RfqInvitation | null };

// The supplier or customer invoice card (invoice_actions): the invoice, and the steps this
// user may take on it when the card was built. The card reads the rest itself.
// remind: a customer invoice past due, with the reminder to copy.
export type InvoiceStepCode = "review" | "submit" | "match" | "approve" | "issue" | "remind";
export type InvoiceActionsProps = { ref: PartRef; steps: InvoiceStepCode[] };

// The sales order card (sales_order_actions), in the same way.
export type SalesOrderStepCode = "confirm" | "reserve" | "ship" | "post";
export type SalesOrderActionsProps = { ref: PartRef; steps: SalesOrderStepCode[]; more?: { ref: PartRef; steps: SalesOrderStepCode[] }[] };

// What one row of a setup card came to: the record it created (an item also
// with its supplier link, when it has a supplier), or why it failed.
export type SetupRowResult =
  | { status: "created"; type: "supplier" | "item"; id: string; label: string; linked?: boolean; linkError?: string }
  | { status: "failed"; error: string };
export type SetupReceipt = { results: Record<string, SetupRowResult> };
