import { useEffect, useRef, useState } from "react";
import { A, Field, FoldCard, inputStyle } from "../../components/ui";
import { FormActionBar, FormHeader, FormSection, focusFirstInvalid, formGridClass, useFormCopy } from "../../components/ui/formLayout";
import { FocusFirstField } from "../../components/ui/FocusFirstField";
import { knownCodeText } from "../../lib/apiErrorText";
import { ITEM_FIELD_LABELS } from "./itemFields";
import { linkedFieldOptions, type LinkedOption } from "./linkedFieldOptions";
import { useMasterDataCopy } from "./masterDataCopy";

// The item form follows the form standard (components/ui/formLayout.tsx):
// what every item needs first, then its stock levels and how it is bought.
// The rest (brand, barcode, notes) waits folded until it is wanted.

// The form's values as typed: numbers stay text until saved, so an empty
// field is sent as null ("not recorded"), never 0.
export type ItemDraft = Record<string, string | boolean>;
export type ItemProblem = { field?: string; code?: string; message?: string };

const BASIC = ["sku", "itemName", "baseUnit", "itemType", "category"];
const STOCK = ["defaultWarehouseId", "reorderPoint", "orderUpToLevel", "safetyStock"];
const PURCHASING = ["purchaseUnit", "minimumOrderQuantity", "lotSize", "purchaseLeadTimeDays"];
const MORE = ["shortName", "brand", "specification", "barcode", "manufacturerPartNumber", "taxCodeId", "comments"];
export const ITEM_FORM_FIELDS = [...BASIC, ...STOCK, ...PURCHASING, ...MORE];
// Where a field spans two columns, so each section's rows come out full.
const WIDE: Record<string, string> = { itemName: "lg:col-span-2", comments: "sm:col-span-2" };
const NUMBERS = new Set(["reorderPoint", "orderUpToLevel", "safetyStock", "minimumOrderQuantity", "lotSize", "purchaseLeadTimeDays"]);

// The server's refusals (itemInputIssues, saveItemMaster) as the person reads
// them, under the field each one names.
const PROBLEMS: Record<string, readonly [english: string, chinese: string]> = {
  SKU_REQUIRED: ["Enter a SKU.", "请填写 SKU。"],
  SKU_INVALID: ["Use at most 64 characters and no spaces.", "最多 64 个字符，不能有空格。"],
  NAME_REQUIRED: ["Enter an item name.", "请填写物料名称。"],
  NAME_TOO_LONG: ["Use at most 200 characters.", "最多 200 个字符。"],
  UNIT_REQUIRED: ["Enter a unit, such as pcs.", "请填写单位，例如 pcs。"],
  NUMBER_INVALID: ["Enter a number, zero or greater.", "请填写不小于 0 的数字。"],
  POSITIVE_NUMBER_REQUIRED: ["Enter a number greater than zero.", "请填写大于 0 的数字。"],
  WHOLE_NUMBER_REQUIRED: ["Enter a whole number, zero or greater.", "请填写不小于 0 的整数。"],
  ORDER_UP_TO_NOT_ABOVE_REORDER_POINT: ["This must be above the reorder point.", "必须大于再订货点。"],
  WAREHOUSE_NOT_FOUND: ["Choose a warehouse from the list.", "请从列表中选择仓库。"],
  DUPLICATE_SKU: ["This SKU is already in use.", "这个 SKU 已被使用。"],
};

export function ItemForm({ sku, unitRecorded, draft, saving, problems, warehouseOptions, taxCodeOptions, onChange, onSave, onCancel }: {
  // The SKU of the item being edited; null for a new item.
  sku: string | null;
  // An item kept without a unit may be saved without one.
  unitRecorded: boolean;
  draft: ItemDraft;
  saving: boolean;
  problems: ItemProblem[];
  warehouseOptions: LinkedOption[] | null;
  taxCodeOptions: LinkedOption[] | null;
  onChange: (key: string, value: string | boolean) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { copy, language } = useMasterDataCopy();
  const formCopy = useFormCopy();
  const editing = sku !== null;
  const formRef = useRef<HTMLFormElement>(null);
  // Focus moves to the first field with a message after a save, not while
  // the person types (typing clears that field's message).
  const saveTried = useRef(false);
  useEffect(() => {
    if (!saveTried.current || !problems.length) return;
    saveTried.current = false;
    if (problems.some((problem) => problem.field)) focusFirstInvalid(formRef.current);
  }, [problems]);
  const save = () => { if (saving) return; saveTried.current = true; onSave(); };
  // Open from the start when the item already has something there.
  const [moreOpen, setMoreOpen] = useState(() => MORE.some((key) => String(draft[key] ?? "").trim() !== ""));
  const required = (key: string) => (!editing && (key === "sku" || key === "baseUnit")) || key === "itemName" || (key === "baseUnit" && unitRecorded);
  const problemText = (problem: ItemProblem) => {
    const pair = problem.code ? PROBLEMS[problem.code] : undefined;
    return pair ? pair[language === "en-US" ? 0 : 1] : knownCodeText(problem.code, language) || problem.message || formCopy("checkFields");
  };
  const field = (key: string) => {
    const label = copy(ITEM_FIELD_LABELS[key]);
    const problem = problems.find((row) => row.field === key);
    const value = String(draft[key] ?? "");
    // A field that names a warehouse or a tax code is chosen from the
    // workspace's own, not typed (the server wants the warehouse's id).
    const linked = key === "defaultWarehouseId" ? warehouseOptions : key === "taxCodeId" ? taxCodeOptions : null;
    // The SKU is locked once the item exists (design audit L4-20).
    const locked = editing && key === "sku";
    return (
      <div key={key} className={WIDE[key]}>
        <Field label={label} required={required(key)} error={problem ? problemText(problem) : null} hint={locked ? copy("The SKU cannot change once the item exists.") : undefined}>
          {linked ? (
            <select data-testid={`item-field-${key}`} value={value} onChange={(event) => onChange(key, event.target.value)} style={inputStyle}>
              <option value="">{copy("Not set")}</option>
              {linkedFieldOptions(linked, value).map((option) => <option key={option.value} value={option.value}>{option.unknown ? `${option.label} (${copy("not in the list")})` : option.label}</option>)}
            </select>
          ) : NUMBERS.has(key) ? (
            <input data-testid={`item-field-${key}`} type="number" min={0} step={key === "purchaseLeadTimeDays" ? 1 : "any"} value={value} onChange={(event) => onChange(key, event.target.value)} style={inputStyle} />
          ) : (
            <input data-testid={`item-field-${key}`} type="text" autoComplete="off" disabled={locked} value={value} onChange={(event) => onChange(key, event.target.value)} style={inputStyle} />
          )}
        </Field>
      </div>
    );
  };
  // Whether the item is kept in stock, or bought at all, is said beside the
  // title of the fields it is about.
  const flag = (key: "inventoryItem" | "purchasable", label: string) => (
    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium max-sm:min-h-9" style={{ color: A.label }}>
      <input type="checkbox" data-testid={`item-flag-${key}`} checked={Boolean(draft[key])} onChange={(event) => onChange(key, event.target.checked)} />
      {label}
    </label>
  );
  // What is about no field of the form (a lost connection, a change by
  // someone else) is said in the action bar.
  const general = problems.filter((problem) => !problem.field || !ITEM_FORM_FIELDS.includes(problem.field));
  const message = problems.length ? <>
    {general.length < problems.length && <div>{formCopy("checkFields")}</div>}
    {general.map((problem, index) => <div key={index}>{problemText(problem)}</div>)}
  </> : null;
  return (
    <form ref={formRef} noValidate data-testid="item-form" onSubmit={(event) => { event.preventDefault(); save(); }} className="space-y-5">
      <FocusFirstField />
      <FormHeader title={editing ? `${copy("Edit item")} ${sku}` : copy("New item")} />
      <fieldset disabled={saving} className="space-y-5">
        <FormSection title={copy("Basic information")}>
          <div className={formGridClass}>
            {BASIC.map(field)}
            <Field label={copy("Status")}>
              <select data-testid="item-field-status" value={String(draft.status)} onChange={(event) => onChange("status", event.target.value)} style={inputStyle}>
                <option value="active">{copy("Active")}</option>
                <option value="inactive">{copy("Inactive")}</option>
              </select>
            </Field>
          </div>
        </FormSection>
        <FormSection title={copy("Stock and reordering")} right={flag("inventoryItem", copy("Inventory item"))}>
          <div className={formGridClass}>{STOCK.map(field)}</div>
        </FormSection>
        <FormSection title={copy("Purchasing")} right={flag("purchasable", copy("Purchasable"))}>
          <div className={formGridClass}>{PURCHASING.map(field)}</div>
        </FormSection>
        <FoldCard title={copy("More details")} line={moreOpen ? null : copy("Brand, barcode, tax code, notes")} open={moreOpen} onToggle={() => setMoreOpen(!moreOpen)} toggleTestId="item-form-more">
          <div className={formGridClass}>{MORE.map(field)}</div>
        </FoldCard>
      </fieldset>
      <FormActionBar onCancel={onCancel} submit={{ label: copy("Save item"), onClick: save, busy: saving, testId: "item-save" }} message={message} messageTestId="item-form-errors" />
    </form>
  );
}
