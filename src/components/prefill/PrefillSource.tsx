import { Sparkles } from "lucide-react";
import { useI18n } from "../../i18n/I18n";
import { A } from "../ui";
import type { PrefillEntry, PrefillOrigin, PrefillSource } from "../../lib/prefill";

// A prefilled field's label says where its value came from
// (docs/ai-prefill-autocomplete-design.md §3). English with its Chinese
// translation, chosen by the interface language.
const SOURCE_LABELS: Record<PrefillSource, readonly [string, string]> = {
  record: ["From the record", "来自记录"],
  default: ["Default", "默认值"],
  template: ["Template", "模板"],
  history: ["Your last value", "你上次填写"],
  workspace_history: ["Used in this workspace", "本工作区用过"],
  model: ["AI wording", "AI 措辞"],
};

// Known references get a precise label; any other keeps the source's label.
const REF_LABELS: Record<string, readonly [string, string]> = {
  "assistant:gap": ["From the stock check", "来自库存检查"],
  "assistant:quantity": ["Quantity you gave the assistant", "你在助手中给出的数量"],
  "assistant:reorder_quantity": ["Suggested by the reorder list", "补货清单建议的数量"],
  "assistant:your_reason": ["Your reason, from the assistant", "你在助手中给出的原因"],
  "assistant:your_description": ["Description you gave the assistant", "你在助手中给出的描述"],
  "assistant:your_unit": ["Unit you gave the assistant", "你在助手中给出的单位"],
  "assistant:your_supplier": ["Supplier you named in the assistant", "你在助手中指定的供应商"],
  "assistant:your_date": ["Date you gave the assistant", "你在助手中给出的日期"],
  "assistant:reorder_reason": ["Basis from the reorder list", "补货清单的依据"],
  "assistant:reason": ["Reason from the assistant", "来自助手的原因"],
  "assistant:due": ["Date from the assistant", "来自助手的日期"],
  "assistant:supplier": ["Supplier from the assistant", "来自助手的供应商"],
  "assistant:item": ["Item from the assistant", "来自助手的物料"],
  "reorder_list:gap": ["Quantity from the reorder list", "来自补货清单的数量"],
  "reorder_list:reason": ["Reason from the reorder list", "来自补货清单的原因"],
  "reorder_list:due": ["Date from the reorder list", "来自补货清单的日期"],
  "reorder_list:supplier": ["Preferred supplier from the reorder list", "来自补货清单的首选供应商"],
  "reorder_list:item": ["Item from the reorder list", "来自补货清单的物料"],
  "reorder_list:enter_quantity": ["Enter the quantity: the reorder list has no shortfall in this unit", "请填写数量：补货清单在此单位下没有缺口"],
  // The reorder list raised its shortfall to the supplier's minimum order;
  // with the shortfall at hand the label names it (REF_DETAIL_LABELS).
  "reorder_list:supplier_minimum": ["Supplier minimum", "按供应商最小起订量"],
  "earlier_document:gap": ["Same quantity as before", "与原单据的数量相同"],
  "earlier_document:supplier": ["Same supplier as before", "与原单据的供应商相同"],
  "earlier_document:item": ["Item from the earlier document", "来自原单据的物料"],
  "item_supplier:moq": ["Raised to the minimum order quantity", "已提高到最小起订量"],
  "item_supplier:lead_time": ["Today plus the supplier lead time", "今天加供应商提前期"],
  "item_supplier:preferred": ["Preferred supplier", "首选供应商"],
  "item_supplier:only_approved": ["Only approved source", "唯一已批准供应来源"],
  "item_supplier:choose": ["Choose a supplier: several approved sources, none preferred", "请选择供应商：有多个已批准供应来源，均未设为首选"],
  "item_supplier:choose_preferred": ["Several preferred suppliers: choose one", "有多个首选供应商：请选择一个"],
  // No longer suggested; kept because earlier suggestion trails name it.
  "item_supplier:first_approved": ["First approved supplier", "第一个已批准供应商"],
  "item_supplier:reference_price": ["Reference price", "参考价"],
  "item:default_warehouse": ["Item default warehouse", "物料默认仓库"],
  "supplier:email": ["Supplier contact", "供应商联系人"],
  "purchase_order:warehouse": ["Purchase order warehouse", "采购订单仓库"],
  "user:default_warehouse": ["Your default warehouse", "你的默认仓库"],
  "workspace:only_warehouse": ["Your only warehouse", "你唯一可用的仓库"],
  "clock:now": ["Now", "当前时间"],
  "rfq:quantity": ["From the RFQ", "来自询价单"],
  "rfq:required_date": ["Required date from the RFQ", "询价单的需求日期"],
};

// Labels that name a number the handoff gave beside the value; each
// {placeholder} is filled from the chip's params. Without them the plain
// label above is shown.
const REF_DETAIL_LABELS: Record<string, readonly [string, string]> = {
  "reorder_list:supplier_minimum": ["Supplier minimum (shortfall {shortfall})", "按供应商最小起订量（缺口 {shortfall}）"],
};

const ORIGIN_LABELS: Record<PrefillOrigin, readonly [string, string]> = {
  ai_assistant: ["the assistant", "助手"],
  today_cockpit: ["Today", "今日概览"],
  reorder_list: ["the reorder list", "补货清单"],
  earlier_document: ["the earlier document", "原单据"],
  form: ["this form", "本表单"],
};

const pick = (pair: readonly [string, string], language: string) => (language === "zh-CN" ? pair[1] : pair[0]);

export function prefillSourceLabel(entry: Pick<PrefillEntry, "source" | "ref">, language: string, params: Record<string, string> = {}) {
  const detail = entry.ref ? REF_DETAIL_LABELS[entry.ref] : undefined;
  if (detail) {
    const filled = Object.entries(params).reduce((text, [name, value]) => (value ? text.split(`{${name}}`).join(value) : text), pick(detail, language));
    if (!/\{\w+\}/.test(filled)) return filled;
  }
  const byRef = entry.ref ? REF_LABELS[entry.ref] : undefined;
  return pick(byRef || SOURCE_LABELS[entry.source] || SOURCE_LABELS.default, language);
}

// Shown under a field while it still holds the suggested value. params fill
// a label that names a number from the handoff ({ shortfall: "19 pcs" }).
export function PrefillSourceChip({ entry, current, testId, params }: { entry?: PrefillEntry | null; current?: string | number | null; testId?: string; params?: Record<string, string> }) {
  const { language } = useI18n();
  if (!entry || String(current ?? "").trim() !== String(entry.value ?? "").trim()) return null;
  return (
    <span
      data-testid={testId || "prefill-source"}
      data-prefill-source={entry.source}
      data-prefill-ref={entry.ref || undefined}
      className="mt-1 inline-flex w-fit max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4"
      style={{ background: "#eef4ff", color: A.blue }}
    >
      <Sparkles size={11} className="shrink-0" aria-hidden />
      <span>{prefillSourceLabel(entry, language, params)}</span>
    </span>
  );
}

const BANNER = {
  "en-US": {
    title: "Prefilled from {origin}",
    body: "Each suggested field says where its value came from. Check every field before you save; nothing is saved or submitted until you do.",
    // The request pages have no RFQ step; the assistant's record card does
    // ("Request quotes (RFQ)" on an approved request).
    rfq: "An RFQ starts from an approved purchase request. Save and submit this request; once it is approved, ask the assistant to request quotes for it.",
  },
  "zh-CN": {
    title: "已根据{origin}预填",
    body: "每个预填字段都标明了来源。保存前请逐项核对；在你保存之前，不会保存或提交任何内容。",
    rfq: "询价单从已批准的采购申请发起。请先保存并提交这张申请；批准后，可让助手为它发起询价。",
  },
} as const;

export function PrefillBanner({ origin, intent }: { origin: PrefillOrigin; intent?: string | null }) {
  const { language } = useI18n();
  const copy = BANNER[language === "zh-CN" ? "zh-CN" : "en-US"];
  return (
    <div data-testid="prefill-banner" data-prefill-origin={origin} role="status" className="mt-3 rounded-md px-3 py-2 text-xs leading-5" style={{ background: "#f0f6ff", color: A.blue, border: `0.5px solid ${A.blue}30` }}>
      <div className="flex items-center gap-1.5 font-semibold"><Sparkles size={13} aria-hidden />{copy.title.replace("{origin}", pick(ORIGIN_LABELS[origin], language))}</div>
      <div className="mt-0.5" style={{ color: A.sub }}>{copy.body}</div>
      {intent === "rfq" ? <div data-testid="prefill-banner-rfq" className="mt-0.5" style={{ color: A.sub }}>{copy.rfq}</div> : null}
    </div>
  );
}
