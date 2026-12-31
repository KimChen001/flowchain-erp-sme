import { useState } from "react";
import { Field, Modal, inputStyle } from "../../components/ui";
import { fieldLabelClass, fieldLabelStyle } from "../../components/ui/formLayout";
import { listButtonClass } from "../../components/ui/listLayout";
import { useI18n } from "../../i18n/I18n";
import { apiErrorText } from "../../lib/apiErrorText";
import { createSavedReportView } from "./governedReports";
import { reportColumnLabel, reportLibraryCopy } from "./reportLibraryCopy";
import { REPORT_SUBJECTS } from "./reportSubjects";

export type ReportCatalog = {
  subjects: Array<{ id: string; label: string; detailRoute: string; fields: string[] }>;
  metrics: Array<{ id: string; label: string; subject: string }>;
  fields: Record<string, Array<{ key: string; label: string; type: string }>>;
};

const SHAPES = [["table", "表格"], ["bar", "柱状图"], ["line", "折线图"], ["stacked_bar", "堆叠柱状图"], ["donut", "环形图"]];

const toggled = (list: string[], key: string, on: boolean) => (on ? [...list, key] : list.filter((entry) => entry !== key));

// A new report of one's own: what it is about, how it is drawn, and what it shows.
export function ReportBuilder({ catalog, onClose, onCreated }: { catalog: ReportCatalog; onClose: () => void; onCreated: () => void }) {
  const { language } = useI18n();
  const t = (value: string) => reportLibraryCopy(value, language);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("purchase_orders");
  const [visualization, setVisualization] = useState("table");
  const [columns, setColumns] = useState(REPORT_SUBJECTS.purchase_orders.columns);
  const [measures, setMeasures] = useState<string[]>([]);
  const [nameMissing, setNameMissing] = useState(false);
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  // Every column the report has starts ticked, in the order the catalog lists them.
  const fields = (catalog.fields[subject] || []).filter((field) => REPORT_SUBJECTS[subject].columns.includes(field.key))
    .map((field) => ({ key: field.key, label: field.key === "id" ? t(REPORT_SUBJECTS[subject].id) : reportColumnLabel(field, language) }));
  const metrics = catalog.metrics.filter((metric) => metric.subject === subject);

  const create = async () => {
    if (!name.trim()) return setNameMissing(true);
    setSaving(true);
    setProblem("");
    try {
      await createSavedReportView({
        name: name.trim(), description: t("在报表库中创建"), subject, sourceRoute: REPORT_SUBJECTS[subject].route,
        columns, measures, grouping: [], sorting: [], filters: {}, visualization, visibility: "private",
      });
      onCreated();
    } catch (error) {
      setProblem(apiErrorText(error, language, ["Could not create the report. Try again.", "无法创建报表，请重试。"]));
      setSaving(false);
    }
  };
  const choices = (legend: string, options: Array<{ key: string; label: string }>, chosen: string[], choose: (next: string[]) => void) => (
    <fieldset className="mt-5">
      <legend className={fieldLabelClass} style={fieldLabelStyle}>{t(legend)}</legend>
      <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
        {options.map((option) => (
          <label key={option.key} className="flex min-h-8 items-center gap-2 text-[13px] max-sm:min-h-9">
            <input type="checkbox" checked={chosen.includes(option.key)} onChange={(event) => choose(toggled(chosen, option.key, event.target.checked))} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );

  return (
    <Modal open form={!saving} onClose={onClose} title={t("新建报表")} width={620} footer={<>
      <button type="button" className={listButtonClass.outline} onClick={onClose}>{t("取消")}</button>
      <button type="button" className={listButtonClass.primary} disabled={saving} onClick={() => void create()}>{t("创建报表")}</button>
    </>}>
      <Field label={t("报表名称")} required error={nameMissing ? t("请填写报表名称") : null}>
        <input data-autofocus value={name} onChange={(event) => { setName(event.target.value); setNameMissing(false); }} className="w-full" style={inputStyle} placeholder={t("例如：华东逾期采购订单")} />
      </Field>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label={t("主题")}>
          <select value={subject} className="w-full" style={inputStyle}
            onChange={(event) => { setSubject(event.target.value); setColumns(REPORT_SUBJECTS[event.target.value].columns); setMeasures([]); }}>
            {catalog.subjects.filter((item) => Object.hasOwn(REPORT_SUBJECTS, item.id)).map((item) => <option key={item.id} value={item.id}>{t(item.label)}</option>)}
          </select>
        </Field>
        <Field label={t("展示方式")}>
          <select value={visualization} className="w-full" style={inputStyle} onChange={(event) => setVisualization(event.target.value)}>
            {SHAPES.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </Field>
      </div>
      {choices("字段", fields, columns, setColumns)}
      {metrics.length > 0 && choices("指标", metrics.map((metric) => ({ key: metric.id, label: t(metric.label) })), measures, setMeasures)}
      {problem && <p role="alert" className="mt-4 text-[13px] text-red-600">{problem}</p>}
    </Modal>
  );
}
