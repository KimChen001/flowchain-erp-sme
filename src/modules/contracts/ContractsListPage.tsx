import { useEffect, useRef, useState } from "react";
import { LoadingRows } from "../../components/ui/loading";
import { useNavigate, useSearchParams } from "react-router";
import { AlarmClock, CalendarClock, FilePen, FileSignature, Plus, Search } from "lucide-react";
import { apiJson } from "../../lib/api-client";
import { A, Card, Field, inputStyle } from "../../components/ui";
import { ActionableMetricCard } from "../../components/cards/ActionableMetricCard";
import { ListSearchCard, NothingYet, RefreshButton, ResetButton, listButtonClass } from "../../components/ui/listLayout";
import { ListPager } from "../procurement/listPaging";
import { CONTRACT_TYPES } from "../../../shared/contract-status.mjs";
import { ContractTable } from "./ContractTable";
import {
  CONTRACT_PAGE_SIZE,
  ENDING_STATES,
  STATE_EXPLANATION,
  STATE_LABEL,
  TYPE_LABEL,
  contractErrorText,
  contractsApi,
  useContractCopy,
  type ContractList,
  type ContractState,
  type Person,
} from "./contractShared";
import { usePlaceState } from "../../components/navigation/usePlaceMemory";

// The Contracts list and Ending soon (docs/contracts-module-design.md §3),
// laid out like the purchase-order list: cards, a search card with labelled
// filters, then the list card. Ending soon is the same table filtered to the
// contracts whose key date is inside their reminder window (or past the end
// of one that renews automatically), earliest key date first, never by a
// score (owner rule 2026-10-03). The cards count by state under every
// filter but the state, as the API counts them.

type SupplierOption = { id: string; name: string; code: string };
const LIST_STATES: ContractState[] = ["draft", "active", "notice_due", "ending", "past_end", "ended", "renewed", "terminated"];
const IN_FORCE = "active,notice_due,ending,past_end";

export function ContractsListPage({ mode }: { mode: "all" | "ending" }) {
  const t = useContractCopy();
  const navigate = useNavigate();
  const ending = mode === "ending";
  const [data, setData] = useState<ContractList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [query, setQuery] = usePlaceState("query", "");
  const [type, setType] = usePlaceState("type", "");
  const [searchParams, setSearchParams] = useSearchParams();
  const state = ending ? "" : searchParams.get("state") || "";
  const setState = (value: string) => {
    const params = new URLSearchParams(searchParams);
    if (value) params.set("state", value); else params.delete("state");
    setSearchParams(params, { replace: true });
  };
  const [owner, setOwner] = usePlaceState("owner", "");
  const [supplierId, setSupplierId] = usePlaceState("supplierId", "");
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  // Every owner seen so far, so choosing one does not empty the filter's own options.
  const [knownOwners, setKnownOwners] = useState<Person[]>([]);
  const sequence = useRef(0);
  const loadedOnce = useRef(false);
  // The list a page at a time (the server pages it); a new search or filter
  // starts at the first page (design audit U-14).
  const filterKey = [query, type, state, owner, supplierId, mode].join("|");
  const [pageAt, setPageAt] = usePlaceState("page", { key: filterKey, page: 1 });
  const page = pageAt.key === filterKey ? pageAt.page : 1;
  const setPage = (next: number) => setPageAt({ key: filterKey, page: next });

  const load = async () => {
    const current = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ pageSize: String(CONTRACT_PAGE_SIZE), page: String(page), sort: ending ? "key_date" : "recent" });
      if (query.trim()) params.set("search", query.trim());
      if (type) params.set("type", type);
      if (ending) params.set("state", ENDING_STATES.join(","));
      else if (state) params.set("state", state);
      if (owner) params.set("ownerId", owner);
      if (supplierId) params.set("supplierId", supplierId);
      const next = await contractsApi.list(params);
      if (current !== sequence.current) return;
      setData(next);
      setKnownOwners((seen) => {
        const byId = new Map(seen.map((person) => [person.id, person]));
        for (const contract of next.contracts) if (contract.owner) byId.set(contract.owner.id, contract.owner);
        return [...byId.values()].sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
      });
    } catch (caught) {
      if (current === sequence.current) setError(caught);
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  };
  // Filters apply as they change; typing waits for a short pause.
  useEffect(() => {
    const timer = setTimeout(load, loadedOnce.current ? 300 : 0);
    loadedOnce.current = true;
    return () => clearTimeout(timer);
  }, [query, type, state, owner, supplierId, mode, page]);
  useEffect(() => {
    apiJson<{ suppliers: Array<{ id: string; supplierName?: string; name?: string; supplierCode?: string }> }>("/api/master-data/suppliers")
      .then(({ suppliers: rows }) => setSuppliers((rows || []).map((row) => ({ id: row.id, name: String(row.supplierName || row.name || row.id), code: String(row.supplierCode || "") }))))
      .catch(() => setSuppliers([]));
  }, []);

  const counts = data?.counts;
  const contracts = data?.contracts || [];
  const filtered = Boolean(query || type || (!ending && state) || owner || supplierId);
  const total = ending ? data?.total ?? 0 : counts?.all ?? 0;
  // The server reads at most its scan limit of contracts; then the list says so.
  const truncated = Boolean(data?.limitations?.includes("truncated"));
  const canManage = Boolean(data?.access.manage);
  const resetFilters = () => { setQuery(""); setType(""); setState(""); setOwner(""); setSupplierId(""); };
  const newButton = (testId: string) => canManage ? (
    <button type="button" data-testid={testId} onClick={() => navigate("/app/contracts/new")} className={listButtonClass.primary}>
      <Plus size={13} /> {t("New contract")}
    </button>
  ) : null;
  const count = (value: number | undefined) => (counts ? String(value ?? 0) : "—");
  // No contract at all: one card, not a row of zeros over an empty table.
  if (counts && !error && !filtered && !counts.all) return (
    <div data-testid={ending ? "contracts-ending-page" : "contracts-list-page"}>
      <NothingYet title={t("No contracts yet")} detail={t("Record a signed agreement to track its dates.")} testId="contracts-none">{newButton("contract-new")}</NothingYet>
    </div>
  );

  return (
    <div className="space-y-5" data-testid={ending ? "contracts-ending-page" : "contracts-list-page"}>
      {ending ? (
        // How many wait in each state; what the state means is in the card's tooltip.
        <div className="fc-three-counts grid grid-cols-3 gap-3" data-testid="contracts-ending-explained">
          {ENDING_STATES.map((value) => <ActionableMetricCard key={value} label={t(STATE_LABEL[value])} value={count(counts?.[value])} description={t(STATE_EXPLANATION[value] || "")} to={`/app/contracts/list?state=${value}`} color={value === "past_end" ? A.red : A.orange} />)}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <ActionableMetricCard label={t("In force")} value={counts ? String(counts.active + counts.notice_due + counts.ending + counts.past_end) : "—"} description={t("Active, including those with a date coming up")} to={`/app/contracts/list?state=${IN_FORCE}`} icon={FileSignature} color={A.green} />
          <ActionableMetricCard label={t("Ending soon")} value={count(counts?.ending)} description={t("End date within the reminder window")} to="/app/contracts/list?state=ending" icon={CalendarClock} color={A.orange} />
          <ActionableMetricCard label={t("Notice due")} value={count(counts?.notice_due)} description={t("Renews automatically unless notice is given")} to="/app/contracts/list?state=notice_due" icon={AlarmClock} color={A.orange} />
          <ActionableMetricCard label={t("Drafts")} value={count(counts?.draft)} description={t("Not active yet")} to="/app/contracts/list?state=draft" icon={FilePen} color={A.gray1} />
        </div>
      )}

      {/* The shared search card (design audit U-16). */}
      <ListSearchCard
        title={t("Contract search")}
        subtitle={t("Search contracts by number, their reference, title, supplier, type, state and owner.")}
        activeFilters={[type, !ending && state, owner, supplierId].filter(Boolean).length}
        actions={<>
          <ResetButton onClick={resetFilters} />
          <RefreshButton onClick={load} />
          {newButton("contract-new")}
        </>}
      >
          <Field label={t("Search")}>
            <label className="flex items-center gap-2" style={{ ...inputStyle, paddingTop: 0, paddingBottom: 0 }}>
              <Search size={14} style={{ color: A.gray2 }} />
              <input aria-label={t("Search contracts")} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Number, title or supplier")} className="h-9 min-w-0 flex-1 bg-transparent outline-none" />
            </label>
          </Field>
          <Field label={t("Type")}>
            <select aria-label={t("Type filter")} value={type} onChange={(event) => setType(event.target.value)} style={inputStyle}>
              <option value="">{t("All types")}</option>
              {CONTRACT_TYPES.map((value) => <option key={value} value={value}>{t(TYPE_LABEL[value])}</option>)}
            </select>
          </Field>
          {!ending && (
            <Field label={t("State")}>
              <select aria-label={t("State filter")} value={state} onChange={(event) => setState(event.target.value)} style={inputStyle}>
                <option value="">{t("All states")}</option>
                <option value={IN_FORCE}>{t("In force")}</option>
                {LIST_STATES.map((value) => <option key={value} value={value}>{t(STATE_LABEL[value])}{counts ? ` (${counts[value] ?? 0})` : ""}</option>)}
              </select>
            </Field>
          )}
          <Field label={t("Owner")}>
            <select aria-label={t("Owner filter")} value={owner} onChange={(event) => setOwner(event.target.value)} style={inputStyle}>
              <option value="">{t("All owners")}</option>
              <option value="me">{t("Mine")}</option>
              <option value="none">{t("No owner")}</option>
              {knownOwners.map((person) => <option key={person.id} value={person.id}>{person.name || person.id}</option>)}
            </select>
          </Field>
          <Field label={t("Supplier")}>
            <select aria-label={t("Supplier filter")} value={supplierId} onChange={(event) => setSupplierId(event.target.value)} style={inputStyle}>
              <option value="">{t("All suppliers")}</option>
              {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
            </select>
          </Field>
      </ListSearchCard>

      <Card>
        <div className="flex flex-wrap items-center gap-3 px-5 py-3.5" style={{ borderBottom: "0.5px solid rgba(0,0,0,0.08)" }}>
          <div className="min-w-0">
            <div className="fc-list-title text-sm font-semibold" style={{ color: A.label }}>{t(ending ? "Contracts to act on" : "Contract list")}</div>
            <div className="text-xs" style={{ color: A.sub }} data-testid="contracts-count">
              {t(contracts.length === total ? (total === 1 ? "1 contract" : "{total} contracts") : total === 1 ? "1 contract, {shown} shown" : "{total} contracts, {shown} shown", { total, shown: contracts.length })}
            </div>
          </div>
        </div>
        {truncated && <p className="px-5 pt-3 text-[11px]" style={{ color: A.sub }}>{t("Only the first {count} are shown. Narrow the search to see the rest.", { count: data?.total ?? 0 })}</p>}
        {error ? (
          <div className="p-8 text-center">
            <div role="alert" className="text-sm" style={{ color: A.red }}>{t("Could not load contracts.")} {contractErrorText(error, t)}</div>
            <button type="button" onClick={load} className="mt-3 text-xs text-blue-600">{t("Retry")}</button>
          </div>
        ) : loading && !data ? (
          <LoadingRows label={t("Loading…")} />
        ) : contracts.length === 0 ? (
          <div className="py-14 text-center text-sm" style={{ color: A.sub }} data-testid="contracts-empty">
            {filtered ? (
              <>
                <span className="font-semibold" style={{ color: A.label }}>{t("No contracts match these filters")}</span>
                <br />
                <span className="text-xs">{t("Reset the filters to see every contract.")}</span>
              </>
            ) : (
              <>
                <span className="font-semibold" style={{ color: A.label }}>{t("Nothing to act on now")}</span>
                <br />
                <span className="text-xs">{t("Contracts whose notice deadline or end date is inside their reminder window are listed here.")}</span>
              </>
            )}
          </div>
        ) : (
          <>
            <ContractTable contracts={contracts} canManage={canManage} />
            <ListPager page={page} pageSize={CONTRACT_PAGE_SIZE} total={data?.total ?? 0} onPage={setPage} testId="contracts-pager" />
          </>
        )}
      </Card>
    </div>
  );
}
