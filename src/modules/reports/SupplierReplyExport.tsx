import { useState } from "react";
import { Download } from "lucide-react";
import { A, Modal } from "../../components/ui";
import { apiJson } from "../../lib/api-client";
import { apiErrorText } from "../../lib/apiErrorText";
import { exportWorkbookSheets } from "../../lib/excel/excelWorkbookService";
import { useI18n } from "../../i18n/I18n";
import { listButtonClass } from "../../components/ui/listLayout";

// The supplier reply outcome export (GET /api/admin/supplier-reply-export,
// server/services/supplier-reply-export.mjs): one sheet of replies with their
// outcomes, one of the promised-date changes in the same window with their
// source. Column names are codes, the same in both languages, so a script
// reads any export. Reply text and notes come only from a public-data
// workspace (DD-7). A third sheet, About, says what the export holds and
// whether a sheet was cut. A dialog of the report library, offered to people
// with settings.export.read and procurement.purchase_order.read, the two the
// server checks.

type ExportAnswer = {
  window: { from: string; to: string };
  timeZone: string | null;
  textIncluded: boolean;
  truncated: { replies: boolean; revisions: boolean };
  limit: number;
  about: Array<{ field: string; value: unknown }>;
  replies: Record<string, unknown>[];
  revisions: Record<string, unknown>[];
};
type Pair = readonly [english: string, chinese: string];

const COPY = {
  title: ["Export supplier replies", "导出供应商回复"],
  privacy: ["Codes, ids and dates only. Names and written text are included on public-data workspaces only.", "只含代码、编号和日期。名称和文字内容只在公开数据工作区导出。"],
  from: ["From", "开始日期"],
  to: ["To", "结束日期"],
  defaultWindow: ["Leave both empty for the last 90 days.", "两项都留空则导出最近 90 天。"],
  export: ["Export", "导出"],
  exporting: ["Exporting…", "正在导出…"],
  repliesSheet: ["Supplier replies", "供应商回复"],
  revisionsSheet: ["Promise revisions", "承诺日期修改"],
  aboutSheet: ["About", "说明"],
  failed: ["Could not export the supplier replies.", "无法导出供应商回复。"],
  invalidDay: ["Enter both dates as calendar dates.", "请输入有效的日期。"],
  invalidWindow: ["The start date is after the end date.", "开始日期晚于结束日期。"],
  tooLong: ["Choose a window of at most a year.", "所选期间最长为一年。"],
} as const satisfies Record<string, Pair>;

const ERRORS: Record<string, Pair> = {
  SUPPLIER_REPLY_EXPORT_DAY_INVALID: COPY.invalidDay,
  SUPPLIER_REPLY_EXPORT_WINDOW_INVALID: COPY.invalidWindow,
  SUPPLIER_REPLY_EXPORT_WINDOW_TOO_LONG: COPY.tooLong,
};

const field = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";

export function SupplierReplyExport({ onClose }: { onClose: () => void }) {
  const { language } = useI18n();
  const zh = language === "zh-CN";
  const say = (pair: Pair) => pair[zh ? 1 : 0];
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ tone: "done" | "warn" | "error"; text: string } | null>(null);

  async function run() {
    setBusy(true);
    setStatus(null);
    try {
      // The About sheet's notes follow the interface language; codes and values do not.
      const params = new URLSearchParams({ language: zh ? "zh-CN" : "en-US" });
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      const answer = await apiJson<ExportAnswer>(`/api/admin/supplier-reply-export?${params}`);
      await exportWorkbookSheets(`supplier-replies-${answer.window.from}-to-${answer.window.to}`, [
        { name: say(COPY.repliesSheet), rows: answer.replies },
        { name: say(COPY.revisionsSheet), rows: answer.revisions },
        { name: say(COPY.aboutSheet), rows: answer.about },
      ], answer.timeZone || undefined);
      const counts = zh
        ? `已导出 ${answer.replies.length} 条回复和 ${answer.revisions.length} 次日期修改（${answer.window.from} 至 ${answer.window.to}）。`
        : `Exported ${answer.replies.length} ${answer.replies.length === 1 ? "reply" : "replies"} and ${answer.revisions.length} date ${answer.revisions.length === 1 ? "change" : "changes"}, ${answer.window.from} to ${answer.window.to}.`;
      // Said only of a sheet that was cut, with the rows it holds.
      const cut = [
        answer.truncated.replies && (zh ? `回复只导出了期间内最早的 ${answer.replies.length} 条。` : `The replies sheet holds only the earliest ${answer.replies.length.toLocaleString("en-US")} of the window.`),
        answer.truncated.revisions && (zh ? `日期修改只导出了期间内最早的 ${answer.revisions.length} 次。` : `The date changes sheet holds only the earliest ${answer.revisions.length.toLocaleString("en-US")} of the window.`),
      ].filter(Boolean);
      const shorter = zh ? "请缩短期间再导出其余部分。" : "Choose a shorter window for the rest.";
      setStatus(cut.length ? { tone: "warn", text: [counts, ...cut, shorter].join(" ") } : { tone: "done", text: counts });
    } catch (reason) {
      setStatus({ tone: "error", text: apiErrorText(reason, language, COPY.failed, ERRORS) });
    } finally {
      setBusy(false);
    }
  }

  const day = (label: Pair, value: string, onChange: (value: string) => void, testId: string, bounds: { min?: string; max?: string }) => (
    <label className="grid gap-1 text-sm">
      <span className="font-medium">{say(label)}</span>
      <input type="date" data-testid={testId} className={field} value={value} {...bounds} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
  return (
    <Modal open onClose={onClose} title={say(COPY.title)} width={480} footer={
      <button type="button" data-testid="supplier-reply-export-run" disabled={busy} onClick={run} className={listButtonClass.primary}>
        <Download size={15} />{say(busy ? COPY.exporting : COPY.export)}
      </button>
    }>
      <div data-testid="supplier-reply-export">
        <div className="grid grid-cols-2 gap-3">
          {day(COPY.from, from, setFrom, "supplier-reply-export-from", { max: to || undefined })}
          {day(COPY.to, to, setTo, "supplier-reply-export-to", { min: from || undefined })}
        </div>
        <p className="mt-2 text-xs" style={{ color: A.sub }}>{say(COPY.defaultWindow)}</p>
        <p className="mt-1 text-xs" style={{ color: A.sub }}>{say(COPY.privacy)}</p>
        {status && <p role="status" className="mt-3 text-sm" style={{ color: status.tone === "error" ? A.red : status.tone === "warn" ? A.orange : A.green }}>{status.text}</p>}
      </div>
    </Modal>
  );
}
