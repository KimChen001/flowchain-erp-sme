import { useEffect, useState } from "react";
import { Boxes, MessageSquareText, Plus, ReceiptText, ShoppingCart, Truck, Users } from "lucide-react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { Card, SegmentedControl } from "../../components/ui";
import { LinkList } from "../../components/ui/LinkList";
import { ListStateBlock, listButtonClass } from "../../components/ui/listLayout";
import { useI18n } from "../../i18n/I18n";
import { apiJson } from "../../lib/api-client";
import { usePermissionSet } from "../../lib/usePermissionSet";
import { listSavedReportViews, type SavedReportView, type SavedReportViewActor } from "./governedReports";
import { ReportBuilder, type ReportCatalog } from "./ReportBuilder";
import { reportLibraryCopy } from "./reportLibraryCopy";
import { SavedReportList } from "./SavedReportList";
import { SupplierReplyExport } from "./SupplierReplyExport";

const TABS = [{ label: "标准报表", value: "standard" }, { label: "我的报表", value: "mine" }, { label: "团队共享", value: "team" }];
const STANDARD = [
  { name: "逾期采购订单", route: "/app/reports/procurement?scope=overdue", type: "采购分析", icon: ShoppingCart },
  { name: "销售订单履约", route: "/app/reports/sales", type: "销售分析", icon: Truck },
  { name: "库存风险", route: "/app/reports/inventory", type: "库存分析", icon: Boxes },
  { name: "采购发票", route: "/app/reports/finance", type: "发票分析", icon: ReceiptText },
  { name: "供应商概览", route: "/app/reports/suppliers", type: "供应商分析", icon: Users },
];
const REPLY_EXPORT = { name: "供应商回复", route: "/app/reports/library?export=supplier-replies", type: "导出工作簿", icon: MessageSquareText };

export function ReportLibraryV2() {
  const { language } = useI18n();
  const t = (value: string) => reportLibraryCopy(value, language);
  const permissions = usePermissionSet();
  const [params, setParams] = useSearchParams();
  const canExportReplies = Boolean(permissions?.has("settings.export.read") && permissions.has("procurement.purchase_order.read"));
  const [tab, setTab] = useState("standard");
  const [building, setBuilding] = useState(false);
  const [catalog, setCatalog] = useState<ReportCatalog | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [views, setViews] = useState<SavedReportView[] | null>(null);
  const [actor, setActor] = useState<SavedReportViewActor | null>(null);
  const [loadError, setLoadError] = useState(false);
  const refresh = () => listSavedReportViews().then((result) => { setViews(result.views); setActor(result.actor); setLoadError(false); }).catch(() => setLoadError(true));
  const reloadCatalog = () => apiJson<ReportCatalog>("/api/reports/catalog").then((value) => { setCatalog(value); setCatalogError(false); }).catch(() => setCatalogError(true));
  useEffect(() => { void reloadCatalog(); void refresh(); }, []);
  // The list comes with the last opened first. One's own report stays under My
  // reports once it is shared.
  const shown = (views || []).filter((view) => (tab === "team" ? view.visibility === "team" : view.ownerId === actor?.id));

  return <div className="space-y-4" data-testid="report-library-v2">
    {canExportReplies && params.get("export") === "supplier-replies" && <SupplierReplyExport onClose={() => setParams((now) => { now.delete("export"); return now; }, { replace: true })} />}
    {(loadError || catalogError) && <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{t(loadError ? "无法加载报表库" : "无法加载报表模板")} <button className="ml-3 underline" onClick={() => { void refresh(); void reloadCatalog(); }}>{t("重试")}</button></div>}
    <h1 className="sr-only">{t("报表库")}</h1>
    <Card className="fc-list-search flex flex-wrap items-center justify-between gap-2 p-2.5">
      <SegmentedControl options={TABS.map((item) => ({ ...item, label: t(item.label) }))} value={tab} onChange={setTab} />
      <button type="button" disabled={!catalog} onClick={() => setBuilding(true)} className={listButtonClass.primary}><Plus size={14} aria-hidden="true" />{t("新建报表")}</button>
    </Card>
    {tab === "standard" ? (
      <Card className="p-1.5"><LinkList testId="report-library-standard" items={[...STANDARD, ...(canExportReplies ? [REPLY_EXPORT] : [])].map((report) => ({ key: report.name, to: report.route, icon: report.icon, title: t(report.name), detail: t(report.type) }))} /></Card>
    ) : views ? (
      <SavedReportList views={shown} actor={actor} team={tab === "team"} onChanged={refresh} />
    ) : loadError ? null : <Card><ListStateBlock state="loading" rows={3} /></Card>}
    {building && catalog && <ReportBuilder catalog={catalog} onClose={() => setBuilding(false)} onCreated={() => {
      setBuilding(false);
      setTab("mine");
      void refresh();
      toast.success(t("我的报表已创建"));
    }} />}
  </div>;
}
