import { useCallback } from "react";
import { SearchSelect } from "../../components/ui/SearchSelect";
import type { SearchOption } from "../../components/ui/searchOptions";
import { useI18n } from "../../i18n/I18n";
import { apiJson } from "../../lib/api-client";

// The item of an order line, searched on the server as it is typed (design
// audit L4-01): the form used to list the first 200 active items, so nothing
// past them could be ordered. The search matches SKU or name.

export type PickerItem = { id: string; sku: string; name: string; unit?: string | null };
type ItemSearch = { items: PickerItem[]; itemsMore?: boolean };

// The active items a sales order can hold: the first ones, or those the text matches.
function searchSalesItems(text: string) {
  const params = new URLSearchParams({ view: "items", ...(text ? { itemQuery: text } : {}) });
  return apiJson<ItemSearch>(`/api/sales/order-entry-data?${params.toString()}`);
}

type ItemOption = SearchOption & { item: PickerItem };
const asOption = (item: PickerItem): ItemOption => ({ value: item.id, label: item.sku, detail: item.name, item });

export function ItemPicker({
  value,
  known,
  onChange,
  label,
  ariaLabel,
  required = false,
  error,
  search = searchSalesItems,
  testId = "sales-order-item-picker",
}: {
  value: string;
  // Items the form already knows (the draft's own and those chosen here), for
  // the chosen item's name.
  known: PickerItem[];
  onChange: (item: PickerItem | null) => void;
  label: string;
  ariaLabel: string;
  required?: boolean;
  error?: string;
  // Another list to search (a purchase order's items). The same function on
  // every render: a new one asks again.
  search?: (text: string) => Promise<ItemSearch>;
  testId?: string;
}) {
  const { language } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const chosen = known.find((item) => item.id === value) || null;
  const find = useCallback((text: string) => search(text).then((answer) => ({ options: answer.items.map(asOption), more: answer.itemsMore })), [search]);
  return (
    <div data-testid={testId}>
      <SearchSelect
        label={label}
        ariaLabel={ariaLabel}
        placeholder={say("Search by SKU or item name", "按 SKU 或物料名称搜索")}
        listLabel={say("Matching items", "匹配的物料")}
        value={value}
        search={find}
        current={chosen && asOption(chosen)}
        onChange={(option) => onChange(option?.item || null)}
        required={required}
        error={error}
        moreTestId="sales-order-item-more"
      />
    </div>
  );
}
