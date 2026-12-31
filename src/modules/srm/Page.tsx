import { Link, useLocation } from "react-router";
import { SupplierForm, type PaymentTermOption } from "./SupplierForm";
import { RecordNotes } from "../../components/record/RecordNotes";
import { useDetailBack } from "../../components/navigation/useDetailBack";
import { supplierCopy } from "./supplierCopy";
import { SupplierPerformancePanel, supplierPerformanceTabLabel } from "./supplierPerformance";
import { SupplierActivityCards } from "./supplierActivity";
import { SupplierTierPanel, type Tier, type TierHistoryRow } from "./SupplierTier";
import type { SupplierInsight, SupplierInsights } from "./supplierInsights";
import { sortSuppliersBy, supplierFigures, useSupplierMetricCells } from "./supplierMetrics";
import { Fragment, useEffect, useState, useRef } from "react";
import { LoadingRecord } from "../../components/ui/loading";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { EDIT_TERMS_LABEL, SuppliedItemTermsRow } from "./SuppliedItemTermsRow";
import { ArrowLeft, ChevronDown, Pencil, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { ApiError, apiJson } from "../../lib/api-client";
import { worthFiltering } from "../../lib/worthFiltering";
import { OverviewFieldGrid } from "../../components/document/DocumentShell";
import { Reveal } from "../../components/motion/Motion";
import { A, Card, Chip, Field, inputStyle, useConfirm } from "../../components/ui";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdClass, tdNameClass, tdNowrapClass, tdNumericRightClass, thClass, thRightClass } from "../../components/ui/workbenchTable";
import { ExportButton, ListCard, ListSearchCard, ListStateRow, PrimaryButton, RecordCell, RefreshButton, ResetButton, RowMenu, StatusChip, statusToneOf, listButtonClass, listHeadRowStyle, listRowClass, listRowStyle, listTableCardsRef, rowActionClass, rowMenuCellClass, rowMenuItemClass } from "../../components/ui/listLayout";
import { EntityLink } from "../../components/business/EntityLink";
import { ItemCell } from "../../components/business/ItemCell";
import { useI18n } from "../../i18n/I18n";
import { workspaceCopy } from "../../i18n/workspaceCopy";
import { useMasterDataWriteAccess } from "../master-data/writeAccess";
import { PriceHistoryFacts, priceHistoryKey, usePoPrice, usePriceHistory } from "../procurement/PriceHistoryFacts";
import { ListPager, usePagedRows } from "../procurement/listPaging";
import { useDetailCrumb } from "../../components/navigation/detailCrumb";
import { apiErrorText } from "../../lib/apiErrorText";
import { exportRowsToCsv } from "../../lib/data-export";
import { METRIC_HEADER_TIPS, MetricHeader } from "./supplierMetrics";
import { DataImportLink } from "../master-data/DataImportLink";
import { useRouteAvailability } from "../../app/routeAvailability";
import { SupplierContractsPanel } from "../contracts/SupplierContractsPanel";
import { contractCopy } from "../contracts/contractCopy";
import { usePlaceState } from "../../components/navigation/usePlaceMemory";

type Supplier = {
  id: string;
  supplierCode: string;
  supplierName: string;
  shortName: string;
  status: "draft" | "active" | "inactive";
  businessType: string;
  categories: string[];
  contactName: string;
  telephone: string;
  email: string;
  address: string;
  postalCode: string;
  deliveryCycleDays: number;
  defaultCurrency: string;
  paymentTermsId: string;
  settlementMethod: string;
  creditCode: string;
  taxIdentificationNumber: string;
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  internalComment: string;
  version: number;
  updatedAt: string;
  tier: Tier;
  tierReason: string | null;
  tierSetAt: string | null;
  tierSetBy: { id: string; name: string | null } | null;
  tierReviewedAt?: string | null;
  tierNextReviewOn?: string | null;
  businessOwner: { id: string; name: string | null } | null;
  tierHistory?: TierHistoryRow[];
};
// The list's tabs: everything and the signed-in user's suppliers. Counts come
// from the server. Tiers are not a list tab: what a tier means differs per
// company, so they live on Supplier evaluation (owner decision 2026-10-09).
type ListTab = "all" | "mine";
type TabCounts = { all: number; mine: number };
const LIST_TABS: Array<{ tab: ListTab; label: string; count: keyof TabCounts }> = [
  { tab: "all", label: "All", count: "all" },
  { tab: "mine", label: "Managed by me", count: "mine" },
];
type Relationship = {
  relationshipId: string;
  itemId: string;
  supplierId: string;
  supplierSku: string;
  active: boolean;
  approved: boolean;
  preferred: boolean;
  leadTimeDays: number | null;
  minimumOrderQuantity: number | null;
  referencePrice: number;
  currency: string;
  version: number;
  item?: Item | null;
  // Fields this reader may not see (referencePrice without procurement.prices.read).
  restrictedFields?: string[];
};
type Item = { itemId: string; sku: string; itemName: string; status: string };
const request = <T,>(url: string, method = "GET", body?: unknown) =>
  apiJson<T>(url, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const empty = (currency = "") => ({
  supplierCode: "",
  supplierName: "",
  shortName: "",
  status: "active",
  businessType: "",
  categories: "",
  contactName: "",
  telephone: "",
  email: "",
  address: "",
  postalCode: "",
  deliveryCycleDays: "",
  defaultCurrency: currency,
  // Empty until someone records the agreed term.
  paymentTermsId: "",
  settlementMethod: "",
  creditCode: "",
  taxIdentificationNumber: "",
  bankName: "",
  bankAccountName: "",
  bankAccountNumber: "",
  internalComment: "",
});
const statusLabel = { draft: "草稿", active: "启用", inactive: "停用" };
// The list's long metric headers wrap to two lines; the list scrolls
// sideways with the code and actions columns kept in view, as on purchase orders.
const WRAPPED_HEADERS = new Set(["Spend, 12 months", "Open POs", "Overdue POs", "On time, 90 days", "OTIF, 90 days", "Open issues"]);
// Two short words: narrow enough that the whole table fits a 1440 px screen.
const SHORT_HEADERS = new Set(["Open POs", "Open issues"]);
const NUMERIC_HEADERS = new Set(["Spend, 12 months", "Open POs", "Overdue POs", "On time, 90 days", "OTIF, 90 days", "Open issues"]);
// A supplier's supplied items drawn at a time; the pager under the table
// gives the true total.
const SUPPLIED_ITEM_PAGE_SIZE = 25;
// Suppliers to a page, as on the purchase order list (design audit U-14).
const SUPPLIER_PAGE_SIZE = 50;

function normalizeSupplier(value: Partial<Supplier> & Record<string, unknown>): Supplier {
  const text = (candidate: unknown, fallback = "") => String(candidate ?? "").trim() || fallback;
  const id = text(value.id || value.supplierCode || value.name || value.supplierName);
  const supplierName = text(value.supplierName || value.name, id);
  const rawStatus = text(value.status, "active");
  return {
    id,
    supplierCode: text(value.supplierCode, id),
    supplierName,
    shortName: text(value.shortName),
    status: (["draft", "active", "inactive"].includes(rawStatus) ? rawStatus : "active") as Supplier["status"],
    businessType: text(value.businessType),
    categories: Array.isArray(value.categories) ? value.categories.map((item) => text(item)).filter(Boolean) : [],
    contactName: text(value.contactName),
    telephone: text(value.telephone),
    email: text(value.email),
    address: text(value.address),
    postalCode: text(value.postalCode),
    deliveryCycleDays: Number(value.deliveryCycleDays || 0),
    defaultCurrency: text(value.defaultCurrency),
    paymentTermsId: text(value.paymentTermsId),
    settlementMethod: text(value.settlementMethod),
    creditCode: text(value.creditCode),
    taxIdentificationNumber: text(value.taxIdentificationNumber),
    bankName: text(value.bankName),
    bankAccountName: text(value.bankAccountName),
    bankAccountNumber: text(value.bankAccountNumber),
    internalComment: text(value.internalComment),
    version: Number(value.version || 1),
    updatedAt: text(value.updatedAt),
    tier: ([1, 2, 3].includes(Number(value.tier)) ? Number(value.tier) : null) as Tier,
    tierReason: text(value.tierReason) || null,
    tierSetAt: text(value.tierSetAt) || null,
    tierSetBy: (value.tierSetBy as Supplier["tierSetBy"]) || null,
    tierReviewedAt: text(value.tierReviewedAt) || null,
    tierNextReviewOn: text(value.tierNextReviewOn) || null,
    businessOwner: (value.businessOwner as Supplier["businessOwner"]) || null,
    tierHistory: Array.isArray(value.tierHistory) ? (value.tierHistory as TierHistoryRow[]) : [],
  };
}

export default function SupplierMasterPage({
  focus,
  onNavigate,
  onActiveContextChange,
}: {
  initialView?: string;
  focus?: { entityType: string; entityId: string; at: number } | null;
  onNavigate?: (moduleId: string, focus?: unknown) => void;
  onActiveContextChange?: (context: any) => void;
}) {
  const { language, formatNumber } = useI18n();
  const poPrice = usePoPrice();
  // A failed request in the interface language, never the server's own words.
  const failure = (reason: unknown) => apiErrorText(reason, language, ["Could not save the change. Try again.", "修改保存失败，请重试。"]);
  const copy = (label: string) => supplierCopy(workspaceCopy(label, language), language);
  const en = language === "en-US";
  // Status changes save at once, so each one is confirmed first.
  const confirmDialog = useConfirm();
  const listSeparator = language === "en-US" ? ", " : "、";
  // Supplier edits need master_data.supplier.manage; the supplied-item links
  // are item edits and need master_data.item.manage.
  const writes = useMasterDataWriteAccess();
  // A request for what this supplier supplies starts here, for someone who may make one.
  const mayRequest = Boolean(usePermissionSet()?.has("procurement.purchase_request.create"));
  // The Contracts tab shows only with the contracts capability on and
  // contracts.contract.read, as the Contracts pages themselves do.
  const canReadContracts = useRouteAvailability()("contracts:list");
  const [saving, setSaving] = useState(false);
  const [currencyWarning, setCurrencyWarning] = useState(false);
  const [workspaceCurrency, setWorkspaceCurrency] = useState('');
  // The workspace's payment terms for the form; null when they could not load.
  const [paymentTerms, setPaymentTerms] = useState<PaymentTermOption[] | null>([]);
  const loadPaymentTerms = async () => {
    try {
      const { options } = await request<{ options: Array<{ id: string; code?: string; label?: string; metadata?: { recordId?: string | null } }> }>('/api/master-data/payment-terms/select');
      setPaymentTerms(options.map(option => ({ id: option.code || option.id, label: option.label || option.code || option.id, recordId: option.metadata?.recordId ?? null })));
    } catch { setPaymentTerms(null); }
  };
  const savingRef = useRef(false);
  const [rows, setRows] = useState<Supplier[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(false),
    [query, setQuery] = usePlaceState("query", ""),
    [status, setStatus] = usePlaceState("status", ""),
    [category, setCategory] = usePlaceState("category", ""),
    [tab, setTab] = usePlaceState<ListTab>("tab", "all"),
    [owner, setOwner] = usePlaceState("owner", ""),
    [counts, setCounts] = useState<TabCounts | null>(null);
  // Every owner seen so far, for the owner filter.
  const [knownOwners, setKnownOwners] = useState<Array<{ id: string; name: string | null }>>([]);
  // Metrics for every supplier, read with the page, on Refresh and after a save, not on every search.
  const [insights, setInsights] = useState<SupplierInsights | null>(null);
  const [insightsFailed, setInsightsFailed] = useState(false);
  const { count, spendCell, onTimeCell, otifCell, workspaceCurrency: spendCurrency } = useSupplierMetricCells(supplierFigures(insights, insightsFailed));
  const [sortBy, setSortBy] = usePlaceState<"name" | "spend" | "overdue" | "issues">("sort", "name");
  const loadInsights = async () => {
    try { setInsights(await request<SupplierInsights>("/api/master-data/supplier-insights")); setInsightsFailed(false); }
    catch { setInsights(null); setInsightsFailed(true); }
  };
  useEffect(() => { loadInsights(); }, []);
  const [detailTab, setDetailTab] = useState<"details" | "performance" | "contracts">("details");
  // At a supplier's own address the page waits for that supplier rather than
  // drawing the list first; read or refused, the wait ends.
  const { pathname } = useLocation();
  const [opening, setOpening] = useState(() => /^\/app\/master-data\/suppliers\/[^/]+$/.test(pathname));
  const [selected, setSelected] = useState<Supplier | null>(null),
    [editing, setEditing] = useState<Supplier | null>(null),
    [form, setForm] = useState<any>(empty()),
    [showForm, setShowForm] = useState(false),
    [fieldErrors, setFieldErrors] = useState<any[]>([]),
    [relationships, setRelationships] = useState<Relationship[]>([]),
    [items, setItems] = useState<Item[]>([]),
    [relationshipLimitation, setRelationshipLimitation] = useState(false),
    [relationForm, setRelationForm] = useState({
      itemId: "",
      preferred: false,
      approved: true,
      active: true,
      leadTimeDays: "",
      minimumOrderQuantity: "",
      referencePrice: "",
      // Empty means "use the supplier's default currency" when saving.
      currency: "",
    });
  useDetailCrumb(selected ? `${selected.supplierCode} · ${selected.supplierName}` : null);
  // Only the latest request may fill the list: an older, slower one is dropped.
  const loadSequence = useRef(0);
  const loadedOnce = useRef(false);
  // Every category seen so far, so choosing one does not empty the filter's own options.
  const [knownCategories, setKnownCategories] = useState<string[]>([]);
  const load = async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError(false);
    try {
      const tabFilter = tab === "mine" ? "&owner=me" : "";
      const ownerFilter = tab !== "mine" && owner ? `&owner=${encodeURIComponent(owner)}` : "";
      const data = await request<{ suppliers: Supplier[]; counts?: TabCounts }>(
        `/api/master-data/suppliers?query=${encodeURIComponent(query)}&status=${status}&category=${encodeURIComponent(category)}${tabFilter}${ownerFilter}`,
      );
      if (sequence !== loadSequence.current) return;
      const next = (data.suppliers || []).map((supplier) => normalizeSupplier(supplier));
      setRows(next);
      setCounts(data.counts || null);
      setKnownCategories((current) => [...new Set([...current, ...next.flatMap((r) => (r.categories?.length ? r.categories : [""]))])]);
      setKnownOwners((current) => {
        const byId = new Map(current.map((person) => [person.id, person]));
        for (const row of next) if (row.businessOwner) byId.set(row.businessOwner.id, row.businessOwner);
        return [...byId.values()].sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)));
      });
    } catch {
      // The list says so in its own words.
      if (sequence === loadSequence.current) setError(true);
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  };
  // Filters apply as they change; typing waits for a short pause.
  useEffect(() => {
    const timer = setTimeout(load, loadedOnce.current ? 300 : 0);
    loadedOnce.current = true;
    return () => clearTimeout(timer);
  }, [query, status, category, tab, owner]);
  useEffect(() => {
    if (focus?.entityType === "supplier" && focus.entityId)
      openDetail(focus.entityId);
  }, [focus?.at]);
  const categories = knownCategories.filter(Boolean);
  const openDetail = async (id: string) => {
    try {
      const { supplier } = await request<{ supplier: Supplier }>(
        `/api/master-data/suppliers/${encodeURIComponent(id)}`,
      );
      const normalizedSupplier = normalizeSupplier(supplier);
      if (normalizedSupplier.id !== selected?.id) { setDetailTab("details"); setAddingItem(false); }
      setSelected(normalizedSupplier);
      setOpening(false);
      const [rels, catalog] = await Promise.allSettled([
        request<{ relationships: Relationship[] }>(
          `/api/master-data/suppliers/${encodeURIComponent(id)}/items`,
        ),
        request<{ items: Item[] }>("/api/master-data/items?purchasable=true"),
      ]);
      setRelationships(rels.status === "fulfilled" ? rels.value.relationships : []);
      setItems(catalog.status === "fulfilled" ? (catalog.value.items || []).map((item) => ({
        itemId: String(item.itemId || (item as any).id || item.sku || ""),
        sku: String(item.sku || ""),
        itemName: String(item.itemName || (item as any).name || item.sku || ""),
        status: String(item.status || "active"),
      })) : []);
      setRelationshipLimitation(rels.status === "rejected");
      onActiveContextChange?.({
        module: "srm",
        entityType: "supplier",
        entityId: normalizedSupplier.id,
        entityLabel: normalizedSupplier.supplierName,
      });
    } catch (e: any) {
      setOpening(false);
      toast.error(apiErrorText(e, language, ["Could not load this supplier. Try again.", "供应商加载失败，请重试。"]));
    }
  };
  useEffect(() => { loadPaymentTerms(); }, []);
  // A stored term by its name, whether the supplier holds its code or row id.
  const termName = (stored: string) => {
    const term = (paymentTerms || []).find(option => option.id === stored || option.recordId === stored);
    return term ? `${term.label} (${term.id})` : stored;
  };
  const startCreate = async () => {
    let currency = '';
    try { currency = (await request<{ company: { currency: string } }>('/api/settings-runtime')).company.currency; } catch { /* Let the user choose explicitly. */ }
    setCurrencyWarning(!currency);
    setWorkspaceCurrency(currency);
    setEditing(null);
    setForm(empty(currency));
    setFieldErrors([]);
    setShowForm(true);
    loadPaymentTerms();
  };
  const startEdit = (supplier: Supplier) => {
    setEditing(supplier);
    setCurrencyWarning(false);
    setForm({ ...supplier, categories: (supplier.categories || []).join(",") });
    setFieldErrors([]);
    setShowForm(true);
    loadPaymentTerms();
  };
  const save = async () => {
    if (savingRef.current) return;
    const issues = [];
    if (!String(form.supplierCode).trim()) issues.push({ field: 'supplierCode', message: 'Enter a supplier code.' });
    if (!String(form.supplierName).trim()) issues.push({ field: 'supplierName', message: 'Enter a supplier name.' });
    if (!form.defaultCurrency) issues.push({ field: 'defaultCurrency', message: 'Choose a valid currency.' });
    if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) issues.push({ field: 'email', message: 'Enter a valid email address.' });
    if (form.deliveryCycleDays && (!Number.isInteger(Number(form.deliveryCycleDays)) || Number(form.deliveryCycleDays) < 0)) issues.push({ field: 'deliveryCycleDays', message: 'Lead time must be a whole number of days, zero or greater.' });
    setFieldErrors(issues);
    // The form focuses the first field with a message.
    if (issues.length) return;
    savingRef.current = true; setSaving(true);
    try {
      const body: any = {
        ...form,
        categories: String(form.categories)
          .split(/[,，]/)
          .map((x: string) => x.trim())
          .filter(Boolean),
        deliveryCycleDays: Number(form.deliveryCycleDays || 0),
        expectedVersion: editing?.version,
      };
      // A value shown masked ("****1234") was not readable; leave it as stored.
      if (editing)
        for (const key of ["creditCode", "taxIdentificationNumber", "bankAccountName", "bankAccountNumber"] as const)
          if (String(body[key] || "").startsWith("****")) delete body[key];
      const result = editing
        ? await request<{ supplier: Supplier }>(
            `/api/master-data/suppliers/${editing.id}`,
            "PATCH",
            body,
          )
        : await request<{ supplier: Supplier }>(
            "/api/master-data/suppliers",
            "POST",
            body,
          );
      toast.success(copy("Supplier saved"));
      // Open the saved supplier before closing the form, so the list does not
      // flash between the two.
      await openDetail(result.supplier.id);
      setShowForm(false);
      loadInsights();
      await load();
    } catch (e: unknown) {
      setFieldErrors(
        e instanceof ApiError && e.details.length
          ? e.details
          : [{ message: apiErrorText(e, language, [copy("Could not save supplier. Please try again."), copy("Could not save supplier. Please try again.")]) }],
      );
    } finally { savingRef.current = false; setSaving(false); }
  };
  const toggle = async (supplier: Supplier) => {
    const deactivate = supplier.status === "active";
    const name = supplier.supplierName || supplier.supplierCode;
    const confirmed = await confirmDialog.confirm({
      title: deactivate
        ? (en ? `Set ${name} inactive?` : `停用 ${name}？`)
        : (en ? `Set ${name} active?` : `启用 ${name}？`),
      description: deactivate
        ? (en ? "It can't be chosen for new purchase requests or orders. Records that already use it don't change. You can set it active again later." : "停用后不能在新的采购申请或订单中选择；已使用它的记录不变。之后可以重新启用。")
        : (en ? "It can be chosen for new purchase requests and orders again." : "启用后可以在新的采购申请和订单中再次选择。"),
      confirmLabel: deactivate ? copy("Set inactive") : copy("Set active"),
      tone: deactivate ? "danger" : "primary",
    });
    if (!confirmed) return;
    try {
      await request(`/api/master-data/suppliers/${supplier.id}`, "PATCH", {
        status: deactivate ? "inactive" : "active",
        expectedVersion: supplier.version,
      });
      await load();
      if (selected?.id === supplier.id) await openDetail(supplier.id);
    } catch (e: unknown) {
      toast.error(failure(e));
    }
  };
  // A supplied item set inactive is no longer offered for this supplier.
  const toggleRelationship = async (relationship: Relationship) => {
    const label = relationship.item?.sku || relationship.supplierSku || relationship.item?.itemName || "";
    const deactivate = relationship.active;
    const confirmed = await confirmDialog.confirm({
      title: deactivate
        ? (en ? `Set the supplied item ${label} inactive?` : `停用供货物料 ${label}？`)
        : (en ? `Set the supplied item ${label} active?` : `启用供货物料 ${label}？`),
      description: deactivate
        ? (en ? "This supplier is no longer offered for the item on new purchase requests. You can set it active again later." : "新的采购申请中将不再为该物料提供此供应商。之后可以重新启用。")
        : (en ? "This supplier is offered for the item on new purchase requests again." : "新的采购申请中将再次为该物料提供此供应商。"),
      confirmLabel: deactivate ? copy("Set inactive") : copy("Set active"),
      tone: deactivate ? "danger" : "primary",
    });
    if (confirmed) await updateRelationship(relationship, { active: !relationship.active });
  };
  const addRelationship = async () => {
    if (!selected || !relationForm.itemId) return;
    try {
      await request(
        `/api/master-data/items/${relationForm.itemId}/suppliers`,
        "POST",
        {
          ...relationForm,
          supplierId: selected.id,
          // A blank lead time or MOQ is sent as not recorded, never 0 or 1.
          leadTimeDays: String(relationForm.leadTimeDays ?? "").trim() === "" ? null : Number(relationForm.leadTimeDays),
          minimumOrderQuantity: String(relationForm.minimumOrderQuantity ?? "").trim() === "" ? null : Number(relationForm.minimumOrderQuantity),
          referencePrice: Number(relationForm.referencePrice || 0),
          currency: relationForm.currency || selected.defaultCurrency || undefined,
        },
      );
      await openDetail(selected.id);
      setAddingItem(false);
    } catch (e: any) {
      toast.error(failure(e));
    }
  };
  // True once saved and the supplier reread; a failure is said in a toast.
  const updateRelationship = async (
    relationship: Relationship,
    patch: Partial<Omit<Relationship, "referencePrice">> & { referencePrice?: number | null },
  ) => {
    if (!selected) return false;
    try {
      await request(
        `/api/master-data/items/${relationship.itemId}/suppliers/${relationship.relationshipId}`,
        "PATCH",
        { ...patch, expectedVersion: relationship.version },
      );
      await openDetail(selected.id);
      return true;
    } catch (e: any) {
      toast.error(failure(e));
      // Someone changed it meanwhile: reread, so an open terms form keeps what
      // was typed on the latest terms and its next save sends their version.
      if (e instanceof ApiError && e.code === "VERSION_CONFLICT") await openDetail(selected.id);
      return false;
    }
  };
  // The supplied item whose terms are open for editing, by relationship id.
  const [editingTerms, setEditingTerms] = useState<string | null>(null);
  // The add-item form, closed until asked for.
  const [addingItem, setAddingItem] = useState(false);
  const insightOf = (id: string): SupplierInsight | undefined => insights?.suppliers[id];
  const sortedRows = sortSuppliersBy(rows, sortBy, insightOf, spendCurrency);
  // The suppliers the filters and tab show, in the list's order (product
  // review 2026-11-20, item 30). Contact and commercial terms only: tax and
  // bank details stay on the supplier's page.
  const exportSuppliers = () => void exportRowsToCsv("suppliers-export.csv", sortedRows.map((row) => ({
    [copy("Supplier code")]: row.supplierCode,
    [copy("Supplier name")]: row.supplierName,
    [copy("Status")]: copy(statusLabel[row.status]),
    [copy("Categories")]: (row.categories || []).join(", "),
    [copy("Business owner")]: row.businessOwner?.name || "",
    [copy("Contact name")]: row.contactName,
    [copy("Phone")]: row.telephone,
    [copy("Email")]: row.email,
    [copy("Address")]: row.address,
    [copy("Default currency")]: row.defaultCurrency || "",
    // The term as the page names it; the stored value when the terms could not load.
    [copy("Payment terms")]: (paymentTerms || []).find((term) => term.id === row.paymentTermsId || term.recordId === row.paymentTermsId)?.label || row.paymentTermsId || "",
    // 0 days is a lead time; only a missing one is blank.
    [copy("Delivery lead time (days)")]: row.deliveryCycleDays ?? "",
  })));
  const supplierPage = usePagedRows(sortedRows, SUPPLIER_PAGE_SIZE, [query, status, category, owner, tab, sortBy].join("|"));
  // Earlier PO prices of each supplied item from this supplier only, in the
  // link currency and the item's unit, in one request. Display only.
  // The item being linked gets the same facts under its reference price, in
  // the currency the link will be saved in. Never fills the price.
  const detailBack = useDetailBack("/app/master-data/suppliers", ["Back to suppliers", "返回供应商列表"], () => { setSelected(null); onActiveContextChange?.(null); });
  const relationshipHistoryKey = (r: Relationship) => (selected ? priceHistoryKey({ itemId: r.itemId, currency: r.currency, supplierId: selected.id }) : "");
  const relationFormHistoryKey = selected && writes.items ? priceHistoryKey({ itemId: relationForm.itemId, currency: relationForm.currency || selected.defaultCurrency, supplierId: selected.id }) : "";
  const relationshipHistory = usePriceHistory([...relationships.map(relationshipHistoryKey), relationFormHistoryKey]);
  // One page of supplied items; another supplier starts again at page 1.
  const suppliedItems = usePagedRows(relationships, SUPPLIED_ITEM_PAGE_SIZE, selected?.id || "", "item-page");
  // What is recorded about the supplier; an empty field is left out.
  const recordedFacts = (selected ? [
    ["Short name", selected.shortName],
    ["Business type", selected.businessType],
    ["Categories", (selected.categories || []).join(listSeparator)],
    ["Contact name", selected.contactName],
    ["Phone", selected.telephone],
    ["Email", selected.email],
    ["Address", selected.address],
    ["Postal / ZIP code", selected.postalCode],
    ["Default currency", selected.defaultCurrency],
    ["Payment terms", selected.paymentTermsId ? termName(selected.paymentTermsId) : ""],
    ["Settlement method", selected.settlementMethod],
    ["Business registration ID", selected.creditCode],
    ["Tax ID", selected.taxIdentificationNumber],
    ["Bank name", selected.bankName],
    ["Account holder", selected.bankAccountName],
    ["Account number", selected.bankAccountNumber],
  ] as Array<[string, string]> : [])
    .filter(([, value]) => String(value || "").trim())
    .map(([label, value]) => ({ label: copy(label), value }));
  if (showForm) return <SupplierForm form={form} editing={!!editing} saving={saving} errors={fieldErrors} currencyWarning={currencyWarning} workspaceCurrency={workspaceCurrency} paymentTerms={paymentTerms} onChange={(key, value) => { setForm((current: any) => ({ ...current, [key]: value })); setFieldErrors(current => current.filter(error => error.field !== key)); }} onSave={save} onCancel={() => setShowForm(false)} />;
  const back = (
    <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline max-sm:min-h-9" onClick={detailBack.back}>
      <ArrowLeft size={13} />{detailBack.label}
    </button>
  );
  if (opening && !selected) return <LoadingRecord back={back} />;
  if (selected)
    return (
      <div className="space-y-4">
        {back}
        {/* The header card carries the tabs, so every tab keeps the supplier's name (UI review 11). */}
        <Card className="overflow-hidden" data-testid="supplier-detail-header">
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-5 pt-5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="fc-page-title">{selected.supplierName}</h1>
                {/* In use is the usual case, so only a supplier that is not says so. */}
                {selected.status !== "active" && <StatusChip label={copy(statusLabel[selected.status])} tone={statusToneOf(selected.status)} />}
              </div>
              <div className="mt-1 text-xs" style={{ color: A.sub }}>
                {selected.supplierCode}
              </div>
            </div>
          {(writes.suppliers || (mayRequest && selected.status === "active")) && (
            <div className="flex shrink-0 items-center gap-2">
              {mayRequest && selected.status === "active" && (
                <Link to={`/app/procurement/requests?${new URLSearchParams({ mode: "create", supplierId: selected.id })}`} className={listButtonClass.secondary} data-testid="supplier-new-request"><Plus size={13} />{en ? "New purchase request" : "新建采购申请"}</Link>
              )}
              {writes.suppliers && <>
              <button
                type="button"
                onClick={() => startEdit(selected)}
                className={listButtonClass.secondary}
              >
                <Pencil size={13} />
                {copy("编辑")}</button>
              <RowMenu label={en ? "More" : "更多"} testId="supplier-more">
                <button type="button" data-testid="supplier-toggle-active" onClick={() => void toggle(selected)} className={`${rowMenuItemClass}${selected.status === "active" ? " text-red-700" : ""}`}>
                  {copy(selected.status === "active" ? "Set inactive" : "Set active")}
                </button>
              </RowMenu>
              </>}
            </div>
          )}
          </div>
          <div role="tablist" aria-label={selected.supplierName} className="mt-3 flex gap-5 overflow-x-auto px-5">
            {(canReadContracts ? (["details", "performance", "contracts"] as const) : (["details", "performance"] as const)).map((tab) => (
              <button key={tab} type="button" role="tab" aria-selected={detailTab === tab} data-testid={`supplier-tab-${tab}`} onClick={() => setDetailTab(tab)}
                className="shrink-0 whitespace-nowrap py-2.5 text-xs font-semibold" style={{ color: detailTab === tab ? A.blue : A.gray1, borderBottom: detailTab === tab ? `2px solid ${A.blue}` : "2px solid transparent" }}>
                {tab === "contracts" ? contractCopy("Contracts", language) : supplierPerformanceTabLabel(language, tab)}
              </button>
            ))}
          </div>
        </Card>
        {detailTab === "performance" ? <SupplierPerformancePanel supplierId={selected.id} /> : detailTab === "contracts" && canReadContracts ? <SupplierContractsPanel supplierId={selected.id} /> : <>
        <SupplierActivityCards
          supplierId={selected.id}
          titles={{ orders: copy("采购记录"), risks: copy("风险与异常") }}
          empty={{ orders: copy("暂无采购交易记录"), risks: copy("暂无风险或异常") }}
          lead={<>
          {/* What is recorded, in one grid; an empty field is left out. */}
          {recordedFacts.length > 0 && <div className="px-5 py-4"><OverviewFieldGrid fields={recordedFacts} /></div>}
          <SupplierTierPanel supplier={selected} canEdit={writes.suppliers} onChanged={async () => { await openDetail(selected.id); await load(); }} />
          <RecordNotes type="supplier" id={selected.id} />
          </>}
        />
        <Card className="overflow-hidden">
          <div className="px-5 py-3">
          <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
            <h2 className="fc-section-title" style={{ color: A.label }}>{copy("可供应物料")}</h2>
            {relationships.length === 0 && <span className="text-xs" style={{ color: A.sub }}>{copy("暂无可供应物料")}</span>}
            {writes.items && <button type="button" data-testid="supplied-item-form-toggle" aria-expanded={addingItem} onClick={() => setAddingItem(!addingItem)} className={`${listButtonClass.secondary} ml-auto`}>
              {addingItem ? copy("Cancel") : <><Plus size={13} />{copy("Add supplied item")}</>}</button>}
          </div>
          {relationshipLimitation && <p role="alert" className="mt-2 text-xs text-amber-700">{copy("Supplied-item links are currently unavailable.")}</p>}
          {writes.items && <Reveal open={addingItem}><div className="grid items-end gap-2 px-0.5 pb-1 pt-3 md:grid-cols-[minmax(0,2fr)_auto_minmax(0,1fr)_auto]">
            <Field label={copy("Item")}>
            <select
              aria-label={copy("Select item")}
              value={relationForm.itemId}
              onChange={(e) =>
                setRelationForm({ ...relationForm, itemId: e.target.value })
              }
              style={inputStyle}
            >
              <option value="">{copy("Select item")}</option>
              {items
                .filter(
                  (i) => !relationships.some((r) => r.itemId === i.itemId),
                )
                .map((i) => (
                  <option key={i.itemId} value={i.itemId}>
                    {i.sku} · {i.itemName}
                  </option>
                ))}
            </select>
            </Field>
            <label className="inline-flex h-9 items-center gap-2 whitespace-nowrap text-xs">
              <input
                type="checkbox"
                checked={relationForm.preferred}
                onChange={(e) =>
                  setRelationForm({
                    ...relationForm,
                    preferred: e.target.checked,
                  })
                }
              />
              {copy("Preferred")}
            </label>
            <div>
              <Field label={copy("Reference price")}>
              <input
                aria-label={copy("参考价格")}
                placeholder={copy("参考价格")}
                value={relationForm.referencePrice}
                onChange={(e) =>
                  setRelationForm({
                    ...relationForm,
                    referencePrice: e.target.value,
                  })
                }
                style={inputStyle}
              />
              </Field>
            </div>
            {/* Nothing to add until an item is picked; the button says so. */}
            <button
              type="button"
              data-testid="add-supplied-item"
              onClick={addRelationship}
              disabled={!relationForm.itemId}
              title={relationForm.itemId ? undefined : en ? "Pick an item first" : "请先选择物料"}
              className={`${listButtonClass.primary} h-9 justify-center disabled:cursor-not-allowed`}
            >
              <Plus size={13} />
              {copy("Add supplied item")}</button>
          </div></Reveal>}
          {/* The picked item's earlier prices, under the row so the row stays level. */}
          {writes.items && addingItem && relationFormHistoryKey && <div className="mt-2"><PriceHistoryFacts history={relationshipHistory.histories.get(relationFormHistoryKey)} state={relationshipHistory.state} testId="supplied-item-form-price-history" /></div>}
          </div>
          {relationships.length === 0 ? null : (
            <div>
            <div className={tableScrollClass} ref={listTableCardsRef}>
            <table className={`w-full ${tableBodyTextClass}`}>
              <thead>
                <tr style={listHeadRowStyle}>
                  {([
                    ["Item", false],
                    ["Lead time", true],
                    ["MOQ", true],
                    ["参考价格", true],
                    ...(writes.items ? [["操作", false]] : []),
                  ] as Array<[string, boolean]>).map(([h, numeric]) => (
                    // On a phone card the arrow stands in the corner, where a status would.
                    <th key={h} className={numeric ? thRightClass : thClass} style={{ color: A.gray1 }} data-card-status={h === "操作" ? "" : undefined}>
                      {h === "操作" ? <span className="sr-only">{copy(h)}</span> : copy(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {suppliedItems.pageRows.map((r, index) => (
                  <Fragment key={r.relationshipId}>
                  <tr className={listRowClass} style={listRowStyle(index, suppliedItems.pageRows.length)}>
                    <td className={`${tdClass} min-w-[160px]`}>
                      <ItemCell sku={r.item?.sku || r.itemId} name={r.item?.itemName} itemId={r.itemId} under={(r.preferred || !r.approved || !r.active) && (
                        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                          {/* In use and approved is the usual case, so only what differs says so. */}
                          {r.preferred && <span>{copy("Preferred")}</span>}
                          {!r.approved && <StatusChip label={copy("Not approved")} tone="warning" />}
                          {!r.active && <StatusChip label={copy("停用")} tone="neutral" />}
                        </span>
                      )}>
                        {relationshipHistory.state !== "hidden" && relationshipHistoryKey(r) && <PriceHistoryFacts history={relationshipHistory.histories.get(relationshipHistoryKey(r))} state={relationshipHistory.state} beside={r.referencePrice} testId={`supplied-item-price-history-${r.itemId}`} />}
                      </ItemCell>
                    </td>
                    <td className={tdNumericRightClass}>{r.leadTimeDays == null ? "—" : copy(r.leadTimeDays === 1 ? "1 day" : "{n} days").replace("{n}", formatNumber(r.leadTimeDays))}</td>
                    <td className={tdNumericRightClass}>{r.minimumOrderQuantity == null ? "—" : formatNumber(r.minimumOrderQuantity)}</td>
                    <td className={tdNumericRightClass}>{r.referencePrice === null || r.referencePrice === undefined ? "—" : poPrice(String(r.referencePrice), r.currency)}</td>
                    {writes.items && <td className={`${tdNowrapClass} w-px text-right`}>
                      {/* The terms open under the row and close again. */}
                      <button
                        type="button"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200/60 max-sm:h-9 max-sm:w-9"
                        data-testid="supplied-item-edit-terms"
                        aria-label={`${EDIT_TERMS_LABEL[language === "zh-CN" ? 1 : 0]} ${r.item?.sku || r.itemId}`}
                        title={EDIT_TERMS_LABEL[language === "zh-CN" ? 1 : 0]}
                        aria-expanded={editingTerms === r.relationshipId}
                        onClick={() => setEditingTerms((current) => (current === r.relationshipId ? null : r.relationshipId))}
                      >
                        <ChevronDown size={16} aria-hidden="true" className={`transition-[rotate] duration-200 ${editingTerms === r.relationshipId ? "rotate-180" : ""}`} />
                      </button>
                    </td>}
                  </tr>
                  {writes.items && editingTerms === r.relationshipId && (
                    <SuppliedItemTermsRow
                      colSpan={5}
                      itemLabel={`${r.item?.sku || r.itemId}${r.item?.itemName ? ` · ${r.item.itemName}` : ""}`}
                      currency={r.currency || ""}
                      terms={{ leadTimeDays: r.leadTimeDays, minimumOrderQuantity: r.minimumOrderQuantity, referencePrice: r.referencePrice === undefined || r.referencePrice === null || r.referencePrice === 0 ? null : Number(r.referencePrice) }}
                      priceHidden={(r.restrictedFields || []).includes("referencePrice")}
                      onSave={(changes) => updateRelationship(r, changes)}
                      onCancel={() => setEditingTerms(null)}
                      actions={<>
                        {!r.preferred && <button type="button" className={rowActionClass.neutral} data-testid="supplied-item-set-preferred" onClick={() => updateRelationship(r, { preferred: true })}>{copy("设为首选")}</button>}
                        <button type="button" className={r.active ? rowActionClass.danger : rowActionClass.neutral} data-testid="supplied-item-toggle-active" onClick={() => void toggleRelationship(r)}>{copy(r.active ? "Set inactive" : "Set active")}</button>
                      </>}
                    />
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
            </div>
            {relationships.length > SUPPLIED_ITEM_PAGE_SIZE && <div>
              <ListPager page={suppliedItems.page} pageSize={SUPPLIED_ITEM_PAGE_SIZE} total={relationships.length} onPage={suppliedItems.setPage} testId="supplied-item-pager" />
            </div>}
            </div>
          )}
        </Card>
        </>}
        {confirmDialog.element}
      </div>
    );
  // Laid out like the other list pages (purchase orders, items): a search
  // card with labelled filters, then the list with its tabs. The module shell
  // already shows the page title.
  const filtersApplied = Boolean(query || status || category || owner || tab !== "all");
  const resetFilters = () => { setQuery(""); setStatus(""); setCategory(""); setOwner(""); };
  return (
    <div className="space-y-5">
      {/* The shared search card (design audit U-16): on a phone only the
          search shows; the other filters fold behind Filters. */}
      <ListSearchCard
        title={copy("Supplier search")}
        subtitle={copy("Search suppliers by code, name, status, category and owner.")}
        activeFilters={[status, category, owner].filter(Boolean).length}
        actions={<>
          <ResetButton onClick={resetFilters} />
          <RefreshButton onClick={() => { load(); loadInsights(); }} />
          <ExportButton onClick={exportSuppliers} />
          <DataImportLink type="suppliers" className={listButtonClass.secondary} />
          {writes.suppliers && <PrimaryButton onClick={startCreate} testId="supplier-new">{copy("新增供应商")}</PrimaryButton>}
        </>}
      >
          <Field label={copy("Search")}>
            <input aria-label={copy("搜索供应商")} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={copy("编号或名称")} style={inputStyle} />
          </Field>
          <Field label={copy("状态")}>
            <select aria-label={copy("状态筛选")} value={status} onChange={(e) => setStatus(e.target.value)} style={inputStyle}>
              <option value="">{copy("全部状态")}</option>
              <option value="active">{copy("启用")}</option>
              <option value="inactive">{copy("停用")}</option>
              <option value="draft">{copy("草稿")}</option>
            </select>
          </Field>
          {worthFiltering(knownCategories, category) ? (
            <Field label={copy("经营品类")}>
              <select aria-label={copy("经营品类筛选")} value={category} onChange={(e) => setCategory(e.target.value)} style={inputStyle}>
                <option value="">{copy("全部品类")}</option>
                {categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </Field>
          ) : null}
          <Field label={copy("负责人")}>
            <select
              aria-label={copy("Owner filter")}
              value={tab === "mine" ? "" : owner}
              disabled={tab === "mine"}
              onChange={(e) => setOwner(e.target.value)}
              style={inputStyle}
            >
              <option value="">{copy("All owners")}</option>
              <option value="none">{copy("No owner")}</option>
              {knownOwners.map((person) => (
                <option key={person.id} value={person.id}>{person.name || person.id}</option>
              ))}
            </select>
          </Field>
      </ListSearchCard>

      <ListCard title={copy("Supplier list")} total={error || (loading && rows.length === 0) ? undefined : sortedRows.length} shown={supplierPage.pageRows.length} testId="supplier-list">
        <div className="flex flex-wrap items-end gap-3 px-4 pt-2 sm:px-5" style={{ borderBottom: "0.5px solid rgba(0,0,0,0.08)" }}>
          <div role="tablist" aria-label={copy("Supplier list")} className="flex flex-wrap gap-1">
            {LIST_TABS.map((item) => (
              <button key={item.tab} type="button" role="tab" aria-selected={tab === item.tab} data-testid={`supplier-list-tab-${item.tab}`} onClick={() => setTab(item.tab)}
                className="px-3 py-2 text-xs font-semibold max-sm:min-h-9" style={{ color: tab === item.tab ? A.blue : A.gray1, borderBottom: tab === item.tab ? `2px solid ${A.blue}` : "2px solid transparent" }}>
                {copy(item.label)}{counts ? <span className="ml-1 font-normal tabular-nums" style={{ color: A.sub }}>{formatNumber(counts[item.count])}</span> : null}
              </button>
            ))}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2 pb-2">
            <label className="flex items-center gap-1.5 text-xs" style={{ color: A.sub }}>
              {copy("Sort by")}
              <select aria-label={copy("Sort by")} className="max-sm:!py-2" value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)} style={{ ...inputStyle, width: "auto", minWidth: 120, paddingTop: 4, paddingBottom: 4 }}>
                <option value="name">{copy("Name")}</option>
                <option value="spend">{copy("Spend")}</option>
                <option value="overdue">{copy("Overdue")}</option>
                <option value="issues">{copy("Issues")}</option>
              </select>
            </label>
          </div>
        </div>
          {insightsFailed && <p role="alert" className="px-4 pt-2 text-xs sm:px-5" style={{ color: A.danger }}>{copy("Indicators could not be loaded. Refresh to try again.")}</p>}
          <div className={tableScrollClass}>
            <table className={`w-full min-w-[660px] text-left ${tableBodyTextClass}`}>
              <thead>
                <tr style={{ borderBottom: "0.5px solid rgba(0,0,0,0.06)" }}>
                  {[
                    "供应商",
                    "Spend, 12 months",
                    "Open POs",
                    "Overdue POs",
                    "On time, 90 days",
                    "OTIF, 90 days",
                    "Open issues",
                    ...(writes.suppliers ? ["操作"] : []),
                  ].map((h) => (
                    <th key={copy(h)} title={METRIC_HEADER_TIPS[h] ? copy(METRIC_HEADER_TIPS[h]) : undefined} className={`${thClass} align-bottom${WRAPPED_HEADERS.has(h) ? ` !whitespace-normal ${SHORT_HEADERS.has(h) ? "min-w-[64px]" : "min-w-[84px] sm:max-[1439px]:min-w-[72px]"} max-w-[120px]` : ""}${NUMERIC_HEADERS.has(h) ? " !px-3 text-right sm:max-[1439px]:!px-2" : ""}`} style={{ color: A.gray1 }}>
                      {/* One supplier per row: the singular, not the Suppliers module name. */}
                      {h === "供应商" ? (language === "en-US" ? "Supplier" : "供应商") : h === "操作" ? <span className="sr-only">{copy(h)}</span> : <MetricHeader label={copy(h)} />}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {error ? <ListStateRow colSpan={writes.suppliers ? 8 : 7} state="error" title={copy("供应商数据加载失败")} onRetry={load} />
                  : loading && rows.length === 0 ? <ListStateRow colSpan={writes.suppliers ? 8 : 7} state="loading" />
                  : rows.length === 0 ? <ListStateRow colSpan={writes.suppliers ? 8 : 7} state="empty" title={copy(filtersApplied ? "没有符合筛选条件的供应商" : "暂无供应商")} detail={!filtersApplied && writes.suppliers ? copy("点击“新增供应商”开始维护供应商资料。") : undefined} />
                  : null}
                {!error && supplierPage.pageRows.map((row, index) => (
                  <tr key={row.id} className={listRowClass} style={listRowStyle(index, supplierPage.pageRows.length)}>
                    <td className={`${tdNameClass} w-full max-w-0`}>
                      {/* Who the supplier is takes one column: its code, what it
                          sells and who looks after it under its name. */}
                      <RecordCell title={[row.supplierName, row.supplierCode, (row.categories || []).join(listSeparator), row.businessOwner?.name].filter(Boolean).join(" · ")} under={[row.supplierCode, (row.categories || []).join(listSeparator), row.businessOwner?.name]}>
                        <EntityLink kind="supplier" id={row.id} className={tableLinkClass}>{row.supplierName}</EntityLink>
                        {/* A supplier in use is the usual case, so only one that is not says so. */}
                        {row.status !== "active" && <span className="ml-2"><StatusChip label={copy(statusLabel[row.status])} tone={statusToneOf(row.status)} /></span>}
                      </RecordCell>
                    </td>
                    <td className={`${tdNumericRightClass} !px-3 sm:max-[1439px]:!px-2`}>{spendCell(insightOf(row.id))}</td>
                    <td className={`${tdNumericRightClass} !px-3 sm:max-[1439px]:!px-2`}>{count(insightOf(row.id)?.openPos)}</td>
                    <td className={`${tdNumericRightClass} !px-3 sm:max-[1439px]:!px-2`}>{count(insightOf(row.id)?.overduePos)}</td>
                    <td className={`${tdNumericRightClass} !px-3 sm:max-[1439px]:!px-2`}>{onTimeCell(insightOf(row.id))}</td>
                    <td className={`${tdNumericRightClass} !px-3 sm:max-[1439px]:!px-2`}>{otifCell(insightOf(row.id))}</td>
                    <td className={`${tdNumericRightClass} !px-3 sm:max-[1439px]:!px-2`}>{count(insightOf(row.id)?.openIssues)}</td>
                    {writes.suppliers && <td className={rowMenuCellClass}>
                      <RowMenu label={language === "en-US" ? "More" : "更多"} testId={`supplier-row-more-${row.supplierCode}`}>
                        <button type="button" onClick={() => startEdit(row)} className="w-full rounded px-2 py-1.5 text-left text-xs hover:bg-slate-50">{copy("编辑")}</button>
                        <button type="button" onClick={() => void toggle(row)} className="w-full rounded px-2 py-1.5 text-left text-xs hover:bg-slate-50">{copy(row.status === "active" ? "Set inactive" : "Set active")}</button>
                      </RowMenu>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        {!error && rows.length > 0 && <ListPager page={supplierPage.page} pageSize={SUPPLIER_PAGE_SIZE} total={sortedRows.length} onPage={supplierPage.setPage} testId="supplier-list-pager" />}
      </ListCard>
      {confirmDialog.element}
    </div>
  );
}
