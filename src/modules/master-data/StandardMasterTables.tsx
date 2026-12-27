import { useState } from "react";
import { Eye } from "lucide-react";
import { apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { A, Chip, useConfirm } from "../../components/ui";
import { BusinessEntityLink } from "../../components/business/BusinessEntityLink";
import type { CustomerMaster, PrintTemplateCatalogItem } from "./standardData";
import { orNotProvided, paymentTermLabel, useMasterDataCopy } from "./masterDataCopy";
import { useMasterDataWriteAccess } from "./writeAccess";
import { RecordCell, RowMenu, RowPopover, StatusChip, listHeadRowStyle, listRowClass, listRowStyle, rowMenuCellClass } from "../../components/ui/listLayout";
import { listTableCardsRef, tableBodyTextClass, tableScrollClass, tdNameClass, tdNowrapClass, thClass } from "../../components/ui/workbenchTable";

function creditStyle(status: string) {
  if (status === "正常") return { color: A.green, bg: "#f0faf4" };
  if (status === "受限") return { color: A.red, bg: "#fff1f0" };
  return { color: A.orange, bg: "#fff8f0" };
}

// The list's search card holds Import and New customer. A new customer and an
// edited one open their form in place of the list (CustomerForm).
export function CustomerTable({ customers, onChanged, onEdit }: { customers: CustomerMaster[]; onChanged?: () => void; onEdit: (code: string) => void }) {
  const { copy, language } = useMasterDataCopy();
  // Changing a customer's status needs master_data.customer.manage.
  const canEdit = useMasterDataWriteAccess().customers;
  const [error, setError] = useState("");
  const confirmDialog = useConfirm();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  // Changing a customer's status asks first, as it does for a supplier.
  const setStatus = async (item: CustomerMaster, active: boolean) => {
    const name = item.name || item.code;
    const confirmed = await confirmDialog.confirm({
      title: active ? say(`Set ${name} active?`, `启用 ${name}？`) : say(`Set ${name} inactive?`, `停用 ${name}？`),
      description: active
        ? say("It can be chosen for new sales orders again.", "启用后可以在新的销售订单中再次选择。")
        : say(
          "It can't be chosen for new sales orders. Orders that already use it don't change. You can set it active again later.",
          "停用后不能在新的销售订单中选择；已使用它的订单不变。之后可以重新启用。",
        ),
      confirmLabel: copy(active ? "Set active" : "Set inactive"),
      tone: active ? "primary" : "danger",
      testId: "customer-status-dialog",
    });
    if (!confirmed) return;
    setError("");
    try {
      await apiJson(`/api/master-data/customers/${encodeURIComponent(item.id || item.code)}/${active ? "activate" : "deactivate"}`, { method: "POST", body: JSON.stringify({ expectedVersion: item.version }) });
      onChanged?.();
    } catch (cause) {
      setError(apiErrorText(cause, language, ["Could not change the customer status.", copy("Could not change the customer status.")]));
    }
  };
  // As on the warehouse list, a column no customer here has a value for is left out.
  const someContact = customers.some((item) => item.contact || item.phone);
  const someCredit = customers.some((item) => item.creditStatus);
  return (
    <div>
      {confirmDialog.element}
      {error ? <p role="alert" className="px-5 pt-3 text-xs" style={{ color: A.red }}>{error}</p> : null}
      {customers.length > 0 && (
        <div className={tableScrollClass} ref={listTableCardsRef}>
          {/* Who the customer is takes one column and the contact another; the
              address is on the customer's own page. */}
          <table className={`w-full min-w-[640px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              {["Customer", ...(someContact ? ["Contact"] : []), "Payment terms", ...(someCredit ? ["Credit status"] : [])].map((item) => <th key={item} className={thClass} style={{ color: A.gray1 }}>{copy(item)}</th>)}
              <th className={thClass}><span className="sr-only">{copy("Actions")}</span></th>
            </tr></thead>
            <tbody>{customers.map((item, index) => {
              const credit = creditStyle(item.creditStatus);
              const inactive = item.status === "停用";
              return (
                <tr key={item.code} className={listRowClass} style={listRowStyle(index, customers.length)}>
                  <td className={`${tdNameClass} w-full max-w-0`}>
                    <RecordCell title={`${item.name} · ${item.code}`} under={[item.code]}>
                      <BusinessEntityLink entityType="customer" entityId={item.code}>{item.name}</BusinessEntityLink>
                      {/* A customer in use is the usual case, so only one switched off says so. */}
                      {inactive && <span className="ml-2"><StatusChip label={copy(item.status)} tone="neutral" /></span>}
                    </RecordCell>
                  </td>
                  {someContact && <td className={`${tdNowrapClass} max-w-[200px]`} style={{ color: A.sub }}>
                    {item.contact || item.phone ? <><div className="truncate">{item.contact || item.phone}</div>{item.contact && item.phone && <div className="truncate text-xs tabular-nums">{item.phone}</div>}</> : orNotProvided("")}
                  </td>}
                  <td className={tdNowrapClass} style={{ color: A.sub }}>{orNotProvided(paymentTermLabel(item.paymentTerms, language))}</td>
                  {someCredit && <td className={tdNowrapClass}>{item.creditStatus ? <Chip label={copy(item.creditStatus)} color={credit.color} bg={credit.bg} /> : orNotProvided(item.creditStatus)}</td>}
                  <td className={rowMenuCellClass}>
                    <div className="inline-flex">
                      {/* Changing the status sits in the row's menu, as on the purchase order list. */}
                      {canEdit && item.id ? (
                        <RowMenu label={say("More", "更多")} testId={`customer-row-more-${item.code}`}>
                          <button type="button" data-testid={`customer-edit-${item.code}`} onClick={() => onEdit(item.code)} className="w-full rounded px-2 py-1.5 text-left text-xs hover:bg-slate-50">{copy("Edit")}</button>
                          <button type="button" data-testid={`customer-status-${item.code}`} onClick={() => void setStatus(item, inactive)} className="w-full rounded px-2 py-1.5 text-left text-xs hover:bg-slate-50">{copy(inactive ? "Set active" : "Set inactive")}</button>
                        </RowMenu>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// The built-in layouts, to preview. They are changed in Settings › Company &
// workspace › Documents (DocumentTemplateSettings); a copy made here was kept
// only in the browser, so there is none.
export function PrintTemplateTable({ templates }: { templates: PrintTemplateCatalogItem[] }) {
  const { copy, locale } = useMasterDataCopy();
  const updated = (value: string) => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) : value; };
  return (
    // Phone rows become cards, as on the other master data lists.
    <div className={tableScrollClass} ref={listTableCardsRef}>
      <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
        <thead><tr style={{ borderBottom: "0.5px solid rgba(0,0,0,0.06)" }}>
          {["Template name", "Last updated", "Status", "Actions"].map((item, index) => <th key={item} className={`${thClass} ${index ? "" : "w-[45%]"}`} style={{ color: A.gray1 }}>{copy(item)}</th>)}
        </tr></thead>
        <tbody>{templates.map((item, index) => {
          const name = copy(item.name);
          return (
            <tr key={item.id} className="transition-colors hover:bg-blue-50/40" style={{ borderBottom: index < templates.length - 1 ? "0.5px solid rgba(0,0,0,0.04)" : "none" }}>
              <td className={`${tdNameClass} w-[45%] min-w-[156px] max-w-0`}><RecordCell title={`${name} · ${copy(item.documentType)}`} under={[copy(item.documentType)]}>{name}</RecordCell></td>
              <td className={tdNowrapClass} style={{ color: A.sub }}>{updated(item.updatedAt)}</td>
              <td className={tdNowrapClass}><Chip label={copy(item.isDefault ? "Default" : "Custom")} color={item.isDefault ? A.green : A.blue} bg={item.isDefault ? "#f0faf4" : "#f0f6ff"} /></td>
              <td className={tdNowrapClass}>
                <div className="flex items-center gap-1.5">
                  <RowPopover summary={<><Eye size={12} />{copy("Preview")}</>} summaryClassName="flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-900" panelClassName="w-64 p-3" testId={`print-template-preview-${item.id}`}><div className="font-semibold">{name}</div><div className="mt-2 text-slate-500">{copy("Document type: {value}", { value: copy(item.documentType) })}</div><div className="mt-1 text-slate-500">{copy("Updated: {value}", { value: updated(item.updatedAt) })}</div></RowPopover>
                </div>
              </td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}
