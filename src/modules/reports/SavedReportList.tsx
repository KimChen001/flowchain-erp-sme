import { Copy, Share2, Trash2 } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { A, useConfirm } from "../../components/ui";
import { ListCard, NothingYet, RecordCell, RowMenu, listHeadRowStyle, listRowClass, listRowStyle, listTableCardsRef, rowMenuItemClass } from "../../components/ui/listLayout";
import { tableBodyTextClass, tableLinkClass, tableScrollClass, tdClass, tdNameClass, thClass } from "../../components/ui/workbenchTable";
import { useI18n } from "../../i18n/I18n";
import { apiErrorText } from "../../lib/apiErrorText";
import { formatDateTimeInTimeZone } from "../../lib/format";
import { cloneSavedReportView, deleteSavedReportView, updateSavedReportView, type SavedReportView, type SavedReportViewActor } from "./governedReports";
import { reportLibraryCopy } from "./reportLibraryCopy";
import { REPORT_SUBJECTS } from "./reportSubjects";

// The report as it was saved: its page with the filters and choices kept in it.
export function savedReportAddress(view: SavedReportView) {
  const query = new URLSearchParams(view.filters);
  const keep = (key: string, value: string | undefined | false) => { if (value) query.set(key, value); };
  query.set("savedView", view.viewId);
  keep("comparison", view.comparison);
  keep("topN", view.topN ? String(view.topN) : "");
  keep("from", view.dateRange?.from);
  keep("to", view.dateRange?.to);
  keep("columns", view.columns.join(","));
  keep("columnOrder", view.columnOrder?.join(","));
  keep("sorting", view.sorting.length > 0 && JSON.stringify(view.sorting));
  keep("grouping", view.grouping.join(","));
  keep("measures", view.measures.join(","));
  keep("visualization", view.visualization);
  keep("hiddenCharts", view.hiddenCharts?.join(","));
  keep("chartOrder", view.chartOrder?.join(","));
  return `${view.sourceRoute}?${query}`;
}

// The reports someone saved, the last opened first. A row opens its report; what
// else can be done with it is in the row's menu.
export function SavedReportList({ views, actor, team, onChanged }: { views: SavedReportView[]; actor: SavedReportViewActor | null; team: boolean; onChanged: () => void }) {
  const { language, locale, timezone } = useI18n();
  const say = (english: string, chinese: string) => (language === "en-US" ? english : chinese);
  const t = (value: string) => reportLibraryCopy(value, language);
  const confirmDialog = useConfirm();
  // The server decides; these only hide buttons that would be refused. Owners
  // share and delete their views, and workspace managers may also delete team views.
  const owns = (view: SavedReportView) => Boolean(actor) && view.ownerId === actor?.id;
  const canDelete = (view: SavedReportView) => owns(view) || (view.visibility === "team" && Boolean(actor?.canManageTeamViews));
  const run = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      toast.success(done);
    } catch (error) {
      toast.error(t("无法完成此操作"), { description: apiErrorText(error, language, ["Try again.", "请重试。"]) });
    } finally {
      onChanged();
    }
  };
  const copyOf = (view: SavedReportView) => run(() => cloneSavedReportView(view.viewId, say(`${view.name} (Copy)`, `${view.name}（副本）`)), t("报表已复制"));
  const share = (view: SavedReportView) => run(
    () => updateSavedReportView(view.viewId, { visibility: view.visibility === "team" ? "private" : "team", expectedVersion: view.version }),
    view.visibility === "team" ? say("No longer shared", "已取消共享") : say("Shared with the team", "已与团队共享"),
  );
  const remove = async (view: SavedReportView) => {
    const confirmed = await confirmDialog.confirm({
      title: say(`Delete ${view.name}?`, `删除 ${view.name}？`),
      description: say("The saved report is removed. The business data in it does not change.", "将移除这个已保存的报表，其中的业务数据不受影响。"),
      confirmLabel: t("删除"),
      tone: "danger",
    });
    if (confirmed) await run(() => deleteSavedReportView(view.viewId), say("Report deleted", "报表已删除"));
  };

  if (!views.length) {
    return team
      ? <NothingYet title={say("No shared reports yet", "还没有共享的报表")} detail={say("Share one from the menu of its row in My reports.", "在“我的报表”中，从报表所在行的菜单里共享。")} />
      : <NothingYet title={say("No reports of your own yet", "你还没有报表")} detail={say("Create one here, or save a view on an analytics page.", "在这里新建，或在分析页保存当前视图。")} />;
  }
  return (
    <ListCard title={t(team ? "团队共享" : "我的报表")} total={views.length} testId="saved-report-list">
      {confirmDialog.element}
      <div className={tableScrollClass} ref={listTableCardsRef}>
        <table className={`w-full text-left ${tableBodyTextClass}`}>
          <thead><tr style={listHeadRowStyle}>
            <th className={`${thClass} w-[55%]`} style={{ color: A.gray1 }}>{t("报表名称")}</th>
            {team && <th className={thClass} style={{ color: A.gray1 }}>{t("创建人")}</th>}
            <th className={thClass} style={{ color: A.gray1 }}>{t("最近使用")}</th>
            <th className={thClass}><span className="sr-only">{t("操作")}</span></th>
          </tr></thead>
          <tbody>{views.map((view, index) => (
            <tr key={view.viewId} className={listRowClass} style={listRowStyle(index, views.length)} data-testid="saved-report-row">
              <td className={`${tdNameClass} w-[55%] min-w-[156px] max-w-0`}>
                <RecordCell title={view.name} under={[t(REPORT_SUBJECTS[view.subject]?.label || "报表"), !team && view.visibility === "team" ? say("Shared with the team", "已与团队共享") : null]}>
                  <Link to={savedReportAddress(view)} className={tableLinkClass}>{view.name}</Link>
                </RecordCell>
              </td>
              {team && <td className={tdClass} style={{ color: A.sub }}>{view.ownerName}</td>}
              <td className={`${tdClass} whitespace-nowrap`} style={{ color: A.sub }}>{formatDateTimeInTimeZone(view.lastOpenedAt, locale, timezone)}</td>
              <td className={`${tdClass} text-right`}>
                <RowMenu label={say(`More for ${view.name}`, `${view.name}的更多操作`)}>
                  <button type="button" className={rowMenuItemClass} onClick={() => void copyOf(view)}><Copy size={14} aria-hidden="true" />{t("复制")}</button>
                  {owns(view) && <button type="button" className={rowMenuItemClass} onClick={() => void share(view)}><Share2 size={14} aria-hidden="true" />{view.visibility === "team" ? say("Stop sharing", "取消共享") : say("Share with the team", "与团队共享")}</button>}
                  {canDelete(view) && <button type="button" className={`${rowMenuItemClass} text-red-600`} onClick={() => void remove(view)}><Trash2 size={14} aria-hidden="true" />{t("删除")}</button>}
                </RowMenu>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </ListCard>
  );
}
