import { useEffect, useState } from "react";
import { A } from "../ui";
import { apiJson } from "../../lib/api-client";
import { useI18n } from "../../i18n/I18n";

// Under the status of a document that waits for approval, when this reader is
// offered no Approve: who can give it, and that whoever entered a document
// does not approve it (server/services/approval-waiting-service.mjs). Nothing
// is shown while it loads or when it cannot be read: the status still stands.

export type ApprovalType = "purchase_request" | "purchase_order" | "purchase_order_change" | "supplier_invoice" | "customer_invoice" | "return_authorization";
type Waiting = { own: boolean; approvers: string[]; total: number };

export function WaitingForApproval({ type, id, refreshKey = "" }: { type: ApprovalType; id: string; refreshKey?: string | number }) {
  const { language } = useI18n();
  const say = (en: string, zh: string) => (language === "zh-CN" ? zh : en);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  useEffect(() => {
    let active = true;
    setWaiting(null);
    apiJson<Waiting>(`/api/approvals/waiting?type=${type}&id=${encodeURIComponent(id)}`)
      .then((next) => { if (active) setWaiting(next); })
      .catch(() => {});
    return () => { active = false; };
  }, [type, id, refreshKey]);
  if (!waiting) return null;
  const others = waiting.total - waiting.approvers.length;
  const names = [...waiting.approvers, ...(others > 0 ? [say(`${others} more`, `另外 ${others} 人`)] : [])];
  const who = names.length > 1 ? `${names.slice(0, -1).join(say(", ", "、"))}${say(" or ", " 或 ")}${names[names.length - 1]}` : names[0];
  return (
    <p className="mt-1 text-xs" style={{ color: A.sub }} data-testid="waiting-for-approval">
      {who
        ? <>{say(`Waiting for ${who} to approve.`, `等 ${who} 批准。`)}{waiting.own ? say(" You entered it, so someone else approves it.", "这张是你提的，要由别人批。") : ""}</>
        : say("No one else in this workspace may approve it. An administrator can give someone the right in Settings.", "工作区里没有其他人能批。管理员可以在设置里给人加这个权限。")}
    </p>
  );
}
