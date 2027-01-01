import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { Link, NavLink, useSearchParams } from "react-router";
import { A, Field, inputStyle } from "../../../components/ui";
import { EntityLink } from "../../../components/business/EntityLink";
import { ListCard, ListSearchCard, ListStateRow, NothingYet, RecordCell, ResetButton, StatusChip, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, statusToneOf } from "../../../components/ui/listLayout";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdNameClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../../../components/ui/workbenchTable";
import { apiJson } from "../../../lib/api-client";
import { usePermissionSet } from "../../../lib/usePermissionSet";
import { useWarehouseNames } from "../../../lib/useWarehouseNames";
import { ListPager } from "../../procurement/listPaging";
import { useReturnsCopy } from "../returnsCopy";
import { ReadOnly, ReturnStatus, enabled, failureLines, returnAuthorizationPath, returnPostingPath, returnRequestPath, useReturnFormat, type Failure, type ReturnKind } from "./returnsKit";

// The lists of returns: requests (all of them, only the supplier's under
// Purchasing, only the customers' under Sales), approvals, stock movements,
// and the stock held in quarantine.

type Kind = "requests" | "authorizations" | "postings";
const PAGE_SIZE = 20;

function useServerList(url: string) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(null);
    apiJson<any>(url)
      .then((value) => { if (alive) setData(value); })
      .catch((reason) => { if (alive) setError({ reason, fallback: "Could not load returns" }); });
    return () => { alive = false; };
  }, [url, revision]);
  return { data, error, retry: () => setRevision((value) => value + 1) };
}

function useFilters() {
  const [params, setParams] = useSearchParams();
  return {
    params,
    page: Math.max(1, Number(params.get("page")) || 1),
    set: (name: string, value: string) => setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(name, value); else next.delete(name);
      if (name !== "page") next.delete("page");
      return next;
    }, { replace: name === "q" }),
    reset: () => setParams({}),
  };
}

const TABS = [
  ["/app/inventory/returns/requests", "Returns"],
  ["/app/inventory/returns/authorizations", "Approvals"],
  ["/app/inventory/returns/postings", "Stock movements"],
] as const;

function ReturnTabs({ current }: { current: string }) {
  const { copy } = useReturnsCopy();
  return (
    // One switch, as on Today: the chosen one's background slides over.
    <nav className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl bg-white p-1" style={{ border: `1px solid ${A.border}` }} aria-label={copy("Returns")} data-testid="returns-tabs">
      <LayoutGroup id="returns-tabs">
      {TABS.map(([to, label]) => (
        <NavLink key={to} to={to} aria-current={current === to ? "page" : undefined} className={`relative whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] font-medium ${current === to ? "text-blue-700" : "text-slate-600 hover:bg-slate-100"}`}>
          {current === to && <motion.span layoutId="returns-tab-pill" className="fc-subnav-pill" aria-hidden="true" transition={{ type: "spring", stiffness: 520, damping: 42, mass: 0.8 }} />}
          <span className="relative">{copy(label)}</span>
        </NavLink>
      ))}
      </LayoutGroup>
    </nav>
  );
}

const STATUSES: Record<Kind, string[]> = {
  requests: ["draft", "submitted", "authorized", "partially_executed", "executed", "rejected", "cancelled"],
  authorizations: ["approved", "partially_executed", "executed", "cancelled", "expired", "rejected"],
  postings: ["unposted", "posted", "reversed"],
};

export function ReturnList({ kind, only }: { kind: Kind; only?: ReturnKind }) {
  const returnsCopy = useReturnsCopy();
  const { copy, codeLabel } = returnsCopy;
  const format = useReturnFormat();
  const warehouseName = useWarehouseNames();
  const permissions = usePermissionSet();
  const { params, page, set, reset } = useFilters();
  const statusKey = kind === "postings" ? "postingStatus" : "workflowStatus";
  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  for (const name of ["q", "returnType", statusKey]) if (params.get(name)) query.set(name, params.get(name) || "");
  if (only) query.set("returnType", only);
  const { data, error, retry } = useServerList(`/api/returns/${kind}?${query}`);
  const rows: any[] = data?.[kind] || [];
  const supplier = only === "supplier_return";
  const searchTitle = { requests: copy("Return search"), authorizations: copy("Approval search"), postings: copy("Stock movement search") }[kind];
  const listTitle = { requests: copy("Return list"), authorizations: copy("Approval list"), postings: copy("Stock movement list") }[kind];
  const filtered = Boolean(params.get("q") || params.get(statusKey) || (!only && params.get("returnType")));
  // The supplier or customer, and the warehouse, are under the number.
  const columns = [copy("Number"), ...(only ? [] : [copy("Type")]), kind === "requests" ? (supplier ? copy("Receipt") : only ? copy("Shipment") : copy("Receipt / shipment")) : copy("Return")];
  const span = columns.length + 2;
  const newReturn = kind === "requests" && enabled(data?.capabilities) && permissions?.has("returns.request.create")
    ? <Link to={`/app/inventory/returns/requests/new${only ? `?type=${only}` : ""}`} className={listButtonClass.primary} data-testid="new-return"><Plus size={13} />{copy("New return")}</Link>
    : null;
  const nothingYet = Boolean(data) && !error && !filtered && !Number(data.total || 0) && !rows.length;
  return (
    <div className="space-y-4" data-testid={only ? `${only}-list` : `return-${kind}-list`}>
      {/* Without a request there is nothing authorized or posted either. */}
      {!only && !(nothingYet && kind === "requests") && <ReturnTabs current={`/app/inventory/returns/${kind}`} />}
      <ReadOnly capabilities={data?.capabilities} />
      {nothingYet ? <NothingYet title={copy(kind === "requests" ? "No returns yet" : kind === "authorizations" ? "No approved returns yet" : "No goods returned yet")} detail={kind === "requests" ? copy("Start one from a posted receipt or shipment.") : undefined}>{newReturn}</NothingYet> : <>
      <ListSearchCard
        title={searchTitle}
        activeFilters={[params.get(statusKey), !only && params.get("returnType")].filter(Boolean).length}
        actions={<>
          <ResetButton onClick={reset} />
          {newReturn}
        </>}
      >
        <Field label={copy("Search")}>
          <input style={inputStyle} placeholder={copy("Number, supplier, customer or SKU")} value={params.get("q") || ""} onChange={(event) => set("q", event.target.value)} />
        </Field>
        {!only && (
          <Field label={copy("Type")}>
            <select style={inputStyle} value={params.get("returnType") || ""} onChange={(event) => set("returnType", event.target.value)}>
              <option value="">{copy("All types")}</option>
              <option value="customer_return">{codeLabel("customer_return")}</option>
              <option value="supplier_return">{codeLabel("supplier_return")}</option>
            </select>
          </Field>
        )}
        <Field label={copy("Status")}>
          <select style={inputStyle} value={params.get(statusKey) || ""} onChange={(event) => set(statusKey, event.target.value)}>
            <option value="">{copy("All statuses")}</option>
            {STATUSES[kind].map((value) => <option key={value} value={value}>{codeLabel(value)}</option>)}
          </select>
        </Field>
      </ListSearchCard>
      <ListCard title={listTitle} total={data ? Number(data.total || 0) : undefined} shown={rows.length}>
        <div className={tableScrollClass}>
          <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              {columns.map((label, index) => <th key={label} className={`${thClass} ${index ? "" : "w-[40%]"}`} style={{ color: A.gray1 }}>{label}</th>)}
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Date")}</th>
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Status")}</th>
            </tr></thead>
            <tbody>
              {!data && !error && <ListStateRow colSpan={span} state="loading" />}
              {error && <ListStateRow colSpan={span} state="error" title={failureLines(returnsCopy, error)[0].text} onRetry={retry} />}
              {data && !error && !rows.length && <ListStateRow colSpan={span} state="empty" title={copy("Nothing matches these filters")} />}
              {!error && rows.map((row, index) => {
                const request = row.request || row;
                const [number, to] = kind === "requests" ? [row.requestNumber, returnRequestPath(row.id)] : kind === "authorizations" ? [row.authorizationNumber, returnAuthorizationPath(row.id)] : [row.postingNumber, returnPostingPath(row.id)];
                const type = kind === "postings" ? row.postingType : request.returnType;
                const partner = request.partnerNameSnapshot || "";
                const places = ((row.warehouseIds || [row.warehouseId].filter(Boolean)) as string[]).map(warehouseName).join(", ");
                return (
                  <tr key={row.id} className={listRowClass} style={listRowStyle(index, rows.length)}>
                    <td className={`${tdNameClass} w-[40%] min-w-[156px] max-w-0`}>
                      <RecordCell title={[number, partner, places].filter(Boolean).join(" · ")} under={[partner, places]}><Link className={tableLinkClass} to={to}>{number}</Link></RecordCell>
                    </td>
                    {!only && <td className={tdNowrapClass}>{codeLabel(type)}</td>}
                    <td className={tdNowrapClass}>{kind === "requests" ? row.sourceDocumentNumber || "—" : <Link className={tableLinkClass} to={returnRequestPath(request.id)}>{request.requestNumber}</Link>}</td>
                    <td className={tdNowrapClass}>{format.day(row.postedAt || row.requestedAt || row.createdAt || row.updatedAt)}</td>
                    <td className={tdNowrapClass}><ReturnStatus value={kind === "postings" ? (row.workflowStatus === "cancelled" ? "cancelled" : row.postingStatus) : row.workflowStatus} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {data && !error && <ListPager page={page} pageSize={PAGE_SIZE} total={Number(data.total || 0)} onPage={(value) => set("page", String(value))} testId="returns-pager" />}
      </ListCard>
      </>}
    </div>
  );
}

export function QuarantineList() {
  const returnsCopy = useReturnsCopy();
  const { copy, codeLabel } = returnsCopy;
  const format = useReturnFormat();
  const warehouseName = useWarehouseNames();
  const { params, page, set, reset } = useFilters();
  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  for (const name of ["sku", "warehouseId"]) if (params.get(name)) query.set(name, params.get(name) || "");
  const { data, error, retry } = useServerList(`/api/inventory/quarantine-balances?${query}`);
  const rows: any[] = data?.balances || [];
  const total = Number(data?.total ?? data?.pagination?.total ?? rows.length);
  return (
    <div className="space-y-4" data-testid="quarantine-inventory-workbench">
      <ReadOnly capabilities={data ? { "return-posting": data.capability } : undefined} />
      {data && !error && !params.get("sku") && !params.get("warehouseId") && !total && !rows.length ? <NothingYet title={copy("Nothing is in quarantine")} detail={copy("Held apart from available stock; it cannot be reserved or sold.")} /> : <>
      <ListSearchCard title={copy("Quarantine search")} subtitle={copy("Held apart from available stock; it cannot be reserved or sold.")} actions={<ResetButton onClick={reset} />}>
        <Field label="SKU"><input style={inputStyle} value={params.get("sku") || ""} onChange={(event) => set("sku", event.target.value)} /></Field>
      </ListSearchCard>
      <ListCard title={copy("Quarantine list")} total={data ? total : undefined} shown={rows.length}>
        <div className={tableScrollClass}>
          <table className={`w-full min-w-[600px] text-left ${tableBodyTextClass}`}>
            <thead><tr style={listHeadRowStyle}>
              <th className={`${thClass} w-[40%]`} style={{ color: A.gray1 }}>SKU</th>
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Location")}</th>
              <th className={thRightClass} style={{ color: A.gray1 }}>{copy("Quantity")}</th>
              <th className={thClass} style={{ color: A.gray1 }}>{copy("Status")}</th>
            </tr></thead>
            <tbody>
              {!data && !error && <ListStateRow colSpan={4} state="loading" />}
              {error && <ListStateRow colSpan={4} state="error" title={failureLines(returnsCopy, error)[0].text} onRetry={retry} />}
              {data && !error && !rows.length && <ListStateRow colSpan={4} state="empty" title={copy("Nothing matches these filters")} />}
              {!error && rows.map((row, index) => (
                <tr key={row.id} className={listRowClass} style={listRowStyle(index, rows.length)}>
                  <td className={`${tdNameClass} w-[40%] min-w-[156px] max-w-0`}>
                    <RecordCell title={[row.sku, row.itemName].filter(Boolean).join(" · ")} under={[row.itemName]}><EntityLink kind="item" id={row.sku} className={tableLinkClass}>{row.sku}</EntityLink></RecordCell>
                  </td>
                  <td className={tdNowrapClass}>{[warehouseName(row.warehouseId), row.location].filter(Boolean).join(" · ") || "—"}</td>
                  <td className={`${tdNumericRightClass} font-semibold`}>{format.amount(row.quarantineQuantity, row.unit)}</td>
                  <td className={tdNowrapClass}><StatusChip label={codeLabel(row.status || "active")} tone={statusToneOf(row.status || "active")} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data && !error && <ListPager page={page} pageSize={PAGE_SIZE} total={total} onPage={(value) => set("page", String(value))} testId="quarantine-pager" />}
      </ListCard>
      </>}
    </div>
  );
}
