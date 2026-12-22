import { Loader2, Trash2 } from "lucide-react";
import { A } from "../../../components/ui";
import { translate, useI18n, type TranslationKey } from "../../../i18n/I18n";
import type { SavedConversationSummary } from "./conversations";

// The user's saved conversations, the most recently used first (decision
// V2-12). In the history view each can be opened or deleted, deleting after
// a second click that says it cannot be undone; on the welcome screen the
// latest three can be opened.
export function ConversationList({
  conversations,
  failed,
  currentThreadId,
  confirmDelete,
  compact = false,
  onOpen,
  onAskDelete,
  onCancelDelete,
  onDelete,
  onRetry,
}: {
  conversations: SavedConversationSummary[] | null;
  failed: boolean;
  currentThreadId: string;
  confirmDelete?: string | null;
  compact?: boolean;
  onOpen: (threadId: string) => void;
  onAskDelete?: (threadId: string) => void;
  onCancelDelete?: () => void;
  onDelete?: (threadId: string) => void;
  onRetry?: () => void;
}) {
  const { language, formatDateTime } = useI18n();
  const t = (key: TranslationKey, variables?: Record<string, string | number>) => translate(language, key, variables);
  if (failed) {
    if (compact) return null;
    return (
      <div role="alert" data-testid="ai-history-failed" className="flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-[13px]" style={{ background: A.gray6, color: A.gray1 }}>
        <span>{t("ai.v2.history.loadFailed")}</span>
        {onRetry ? <button type="button" onClick={onRetry} className="min-h-9 font-medium" style={{ color: A.blue }}>{t("ai.v2.retry")}</button> : null}
      </div>
    );
  }
  if (!conversations) {
    if (compact) return null;
    return <p data-testid="ai-history-loading" className="flex items-center gap-2 text-[13px]" style={{ color: A.gray1 }}><Loader2 size={14} className="animate-spin" aria-hidden />{t("ai.v2.history.title")}</p>;
  }
  if (!conversations.length) return compact ? null : <p data-testid="ai-history-empty" className="text-[13px] leading-relaxed" style={{ color: A.gray1 }}>{t("ai.v2.history.empty")}</p>;
  const rows = compact ? conversations.slice(0, 3) : conversations;
  return (
    <ul data-testid={compact ? "ai-history-recent" : "ai-history-list"} className="space-y-1.5">
      {rows.map((row) => {
        const current = row.threadId === currentThreadId;
        const turns = row.turns === 1 ? t("ai.v2.history.turnOne") : t("ai.v2.history.turns", { count: row.turns });
        return (
          <li key={row.threadId} data-testid="ai-history-item" data-thread-id={row.threadId} className="rounded-xl bg-white" style={{ border: `1px solid ${current ? "#BFD3FE" : A.gray4}` }}>
            {confirmDelete === row.threadId ? (
              <div role="group" aria-label={t("ai.v2.history.deleteConfirm")} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px]" style={{ color: A.label }}>
                <span className="min-w-0 flex-1">{t("ai.v2.history.deleteConfirm")}</span>
                <button type="button" data-testid="ai-history-delete-yes" onClick={() => onDelete?.(row.threadId)} className="min-h-9 rounded-lg px-3 font-medium text-white" style={{ background: "#B91C1C" }}>{t("ai.v2.history.deleteYes")}</button>
                <button type="button" data-testid="ai-history-delete-no" onClick={onCancelDelete} className="min-h-9 rounded-lg px-3 font-medium" style={{ color: A.label, border: `1px solid ${A.gray4}` }}>{t("ai.v2.history.deleteNo")}</button>
              </div>
            ) : (
              <div className="flex items-start">
                <button type="button" data-testid="ai-history-open" onClick={() => onOpen(row.threadId)} className="min-h-11 min-w-0 flex-1 rounded-xl px-3 py-2 text-left hover:bg-slate-50">
                  <span className="line-clamp-2 break-words text-[13px] font-medium leading-snug" style={{ color: A.label }}>{row.title}</span>
                  <span className="mt-0.5 block text-[12px]" style={{ color: A.gray1 }}>
                    {formatDateTime(row.updatedAt)} · {turns}{current ? ` · ${t("ai.v2.history.current")}` : ""}
                  </span>
                </button>
                {!compact && onAskDelete ? (
                  <button type="button" data-testid="ai-history-delete" onClick={() => onAskDelete(row.threadId)} aria-label={`${t("ai.v2.history.delete")}: ${row.title}`} title={t("ai.v2.history.delete")} className="m-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100" style={{ color: A.gray1 }}>
                    <Trash2 size={15} aria-hidden />
                  </button>
                ) : null}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
