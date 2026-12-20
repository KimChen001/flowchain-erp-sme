import { useState } from "react";
import { A } from "../../components/ui";
import { rowActionClass } from "../../components/ui/listLayout";
import { useI18n } from "../../i18n/I18n";

// Copies a drafted note to one supplier for a person to send. FlowChain sends
// nothing. If the browser will not copy, the note is shown to select by hand.
export function RfqSupplierMessageButton({ label, text, testId }: { label: string; text: string; testId: string }) {
  const { language } = useI18n();
  const tr = (zh: string, en: string) => (language === "en-US" ? en : zh);
  const [status, setStatus] = useState<"" | "copied" | "failed">("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };
  return (
    <div className="min-w-0">
      <button type="button" className={rowActionClass.neutral} data-testid={testId} data-note={text} onClick={() => void copy()}>{label}</button>
      {status === "copied" && <div className="mt-1 text-[11px]" role="status" style={{ color: A.sub }}>{tr("已复制。FlowChain 不会发送，请自行发给供应商。", "Copied. FlowChain sends nothing; send it to the supplier yourself.")}</div>}
      {status === "failed" && <div className="mt-1" role="status"><div className="text-[11px]" style={{ color: A.sub }}>{tr("无法复制，请手动选择下面的文字。", "Could not copy. Select the text below by hand.")}</div><textarea readOnly rows={6} value={text} className="mt-1 w-full rounded border p-2 text-[11px]" onFocus={(event) => event.currentTarget.select()} /></div>}
    </div>
  );
}
