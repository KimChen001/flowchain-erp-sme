import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import { A } from "../../components/ui";
import { useI18n } from "../../i18n/I18n";
import { useAssistantReady } from "./aiRuntimeGateway";
import type { ReportFinding } from "./v2/ReportFindingRow";

// The pages the assistant can explain (server/domain/ai-assistant-v2-open-page.mjs).
export type AssistantPage = "reorder_list" | "demand" | "supplier_performance";
// The open page, with the item open on it when it shows one.
export type AssistantOpenPage = { page: AssistantPage; pageItem?: string };

// How a page reaches the assistant: it says it is open, asks a question, and a
// report says what stands out on it.
export const AssistantPageContext = createContext<{ setPage: (page: AssistantOpenPage | null) => void; ask: (question: string) => void; setFindings: (findings: ReportFinding[]) => void } | null>(null);

/** The open report's findings, for the assistant's first words while it is open. */
export function useReportFindings(findings: ReportFinding[]) {
  const setFindings = useContext(AssistantPageContext)?.setFindings;
  // Compared by content: the report builds the list anew on every render.
  const content = JSON.stringify(findings);
  useEffect(() => {
    setFindings?.(JSON.parse(content));
    return () => setFindings?.([]);
  }, [content, setFindings]);
}

// A page that works figures out says how in the assistant, not in paragraphs
// of its own (owner, 2026-12-22): one button, whose press asks. `notes` is the
// method text, folded, for a workspace where the assistant does not answer.
// `part`: the figures are one part of a page with more on it. `waiting`: what
// the question is about is still loading, so there is nothing to ask yet.
export function PageHelp({ page, item, question, testId, notes, part = false, waiting = false }: { page: AssistantPage; item?: string; question?: string; testId: string; notes: ReactNode; part?: boolean; waiting?: boolean }) {
  const { t } = useI18n();
  const assistant = useContext(AssistantPageContext);
  const ready = useAssistantReady(Boolean(assistant));
  const [open, setOpen] = useState(false);
  const setPage = assistant?.setPage;
  useEffect(() => {
    setPage?.({ page, ...(item ? { pageItem: item } : {}) });
    return () => setPage?.(null);
  }, [page, item, setPage]);

  const button = "inline-flex min-h-9 items-center gap-1.5 text-xs font-semibold";
  if (assistant && (ready === null || waiting)) return null;
  if (assistant && ready) {
    return (
      <button type="button" data-testid="page-help-ask" onClick={() => assistant.ask(question || t(`ai.v2.page.${page}.ask`))} className={button} style={{ color: A.blue }}>
        <Sparkles size={14} aria-hidden />
        {t(part ? "ai.v2.page.explainPart" : "ai.v2.page.explain")}
      </button>
    );
  }
  return (
    <>
      <button type="button" data-testid={`${testId}-toggle`} aria-expanded={open} aria-controls={testId} onClick={() => setOpen((value) => !value)} className={button} style={{ color: A.blue }}>
        {t("ai.v2.page.method")}
        <ChevronDown size={14} aria-hidden className={open ? "rotate-180" : undefined} />
      </button>
      {open ? <div id={testId} data-testid={testId} className="max-w-3xl basis-full space-y-2 text-xs leading-5" style={{ color: A.sub }}>{notes}</div> : null}
    </>
  );
}
