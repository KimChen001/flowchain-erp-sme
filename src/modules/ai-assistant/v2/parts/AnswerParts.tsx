import type { ReactNode } from "react";
import { safeParsePartProps } from "../../../../../shared/assistant-protocol.mjs";
import { ChartPart } from "./ChartPart";
import { ChoicesPart } from "./ChoicesPart";
import { DataTablePart } from "./DataTablePart";
import { FollowupChips } from "./FollowupChips";
import { InvoiceActionsPart } from "./InvoiceActionsPart";
import { KpiTilesPart } from "./KpiTilesPart";
import { A } from "../../../../components/ui";
import { LanguageScope } from "../../../../i18n/I18n";
import { usePartCopy, type Navigate } from "./partKit";
import { OrderChangePart } from "./OrderChangePart";
import { PurchaseRequestFormPart } from "./PurchaseRequestFormPart";
import { RecordActionsPart } from "./RecordActionsPart";
import { RecordBatchPart } from "./RecordBatchPart";
import { ReorderPointsPart } from "./ReorderPointsPart";
import { RfqActionsPart } from "./RfqActionsPart";
import { RfqInvitationsPart } from "./RfqInvitationsPart";
import { SalesOrderActionsPart } from "./SalesOrderActionsPart";
import { RecordCardsPart } from "./RecordCardsPart";
import { SetupRecordsPart } from "./SetupRecordsPart";
import { SetupStepsPart } from "./SetupStepsPart";
import { StreamingText } from "./StreamingText";
import { TodayDecisionCards } from "../../../overview/DecisionCards";
import type { AnswerPart, CardReceipt, OrderChangeReceipt, PartRef, PrReceipt, RecordActionReceipt, RecordBatchReceipt, ReorderPointsReceipt, SetupReceipt } from "./types";

type Context = {
  threadId: string;
  messageId: string;
  language?: string;
  refs: PartRef[];
  latest: boolean;
  onNavigate?: Navigate;
  onFollowUp?: (question: string) => void;
  onChoose?: (ref: PartRef) => void;
  receipts?: Record<string, PrReceipt>;
  onReceipt?: (partId: string, receipt: PrReceipt) => void;
  // What each setup card created, by part id.
  setupReceipts?: Record<string, SetupReceipt>;
  onSetupReceipt?: (partId: string, receipt: SetupReceipt) => void;
  // What each record or order change card's clicks did, by part id.
  actionReceipts?: Record<string, CardReceipt>;
  onActionReceipt?: (partId: string, receipt: CardReceipt) => void;
  // What each reorder point card saved, by part id.
  pointReceipts?: Record<string, ReorderPointsReceipt>;
  onPointReceipt?: (partId: string, receipt: ReorderPointsReceipt) => void;
  // A saved answer reopened from the conversation list: its forms and record
  // cards were for that moment, so they no longer act (decision V2-12).
  inactive?: boolean;
};

// A form or record card of a saved answer, in place of its buttons.
function InactiveCard({ language }: { language?: string }) {
  const copy = usePartCopy(language);
  return (
    <p data-testid="ai-v2-inactive-card" lang={copy.language} className="rounded-xl px-3 py-2.5 text-[13px] leading-relaxed" style={{ background: A.gray6, color: A.gray1, border: `1px dashed ${A.gray4}` }}>
      {copy.t("ai.v2.saved.inactive")}
    </p>
  );
}

// One renderer per component. Props are checked against the protocol first,
// so a part this client cannot read is left out rather than half drawn.
const RENDERERS: Record<string, (part: Extract<AnswerPart, { type: "ui" }>, props: never, context: Context) => ReactNode> = {
  table: (_part, props, context) => <DataTablePart props={props} language={context.language} onNavigate={context.onNavigate} />,
  records: (_part, props, context) => <RecordCardsPart props={props} language={context.language} onNavigate={context.onNavigate} />,
  chart: (_part, props, context) => <ChartPart props={props} language={context.language} onNavigate={context.onNavigate} />,
  kpis: (_part, props, context) => <KpiTilesPart props={props} language={context.language} onNavigate={context.onNavigate} />,
  choices: (_part, props, context) => <ChoicesPart props={props} language={context.language} onChoose={context.latest ? context.onChoose : undefined} />,
  pr_form: (part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <PurchaseRequestFormPart props={props} partId={part.id} threadId={context.threadId} messageId={context.messageId} language={context.language} onNavigate={context.onNavigate} receipt={context.receipts?.[part.id] || null} onReceipt={context.onReceipt ? (receipt) => context.onReceipt?.(part.id, receipt) : undefined} />,
  setup_steps: (_part, props, context) => <SetupStepsPart props={props} language={context.language} onNavigate={context.onNavigate} />,
  setup_form: (part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <SetupRecordsPart props={props} partId={part.id} language={context.language} onNavigate={context.onNavigate} receipt={context.setupReceipts?.[part.id] || null} onReceipt={context.onSetupReceipt ? (receipt) => context.onSetupReceipt?.(part.id, receipt) : undefined} />,
  record_actions: (part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <RecordActionsPart props={props} language={context.language} onNavigate={context.onNavigate} receipt={(context.actionReceipts?.[part.id] as RecordActionReceipt | undefined) || null} onReceipt={context.onActionReceipt ? (receipt) => context.onActionReceipt?.(part.id, receipt) : undefined} />,
  record_batch: (part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <RecordBatchPart props={props} language={context.language} onNavigate={context.onNavigate} receipt={(context.actionReceipts?.[part.id] as RecordBatchReceipt | undefined) || null} onReceipt={context.onActionReceipt ? (receipt) => context.onActionReceipt?.(part.id, receipt) : undefined} />,
  reorder_points: (part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <ReorderPointsPart props={props} language={context.language} onNavigate={context.onNavigate} receipt={context.pointReceipts?.[part.id] || null} onReceipt={context.onPointReceipt ? (receipt) => context.onPointReceipt?.(part.id, receipt) : undefined} />,
  order_change: (part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <OrderChangePart props={props} language={context.language} onNavigate={context.onNavigate} receipt={(context.actionReceipts?.[part.id] as OrderChangeReceipt | undefined) || null} onReceipt={context.onActionReceipt ? (receipt) => context.onActionReceipt?.(part.id, receipt) : undefined} />,
  rfq_invitations: (_part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <RfqInvitationsPart props={props} language={context.language} onNavigate={context.onNavigate} />,
  invoice_actions: (_part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <InvoiceActionsPart props={props} onNavigate={context.onNavigate} />,
  sales_order_actions: (_part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <SalesOrderActionsPart props={props} onNavigate={context.onNavigate} />,
  rfq_actions: (_part, props, context) => context.inactive ? <InactiveCard language={context.language} /> : <RfqActionsPart props={props} onNavigate={context.onNavigate} />,
  // Today's decision cards, read from Today with their own buttons (show_decisions).
  decisions: (_part, props: { keys: string[]; more?: number }) => <TodayDecisionCards keys={props.keys} more={props.more || 0} />,
  // Next questions only under the latest answer.
  followups: (_part, props, context) => context.latest ? <FollowupChips props={props} language={context.language} onFollowUp={context.onFollowUp} /> : null,
};

// The parts that show records or a form. The answer's first sentence goes
// above the first of them, whenever the model wrote it (2026-11-05: fifteen
// order cards came before "The table lists all 15").
const DISPLAYS = new Set(["table", "records", "chart", "kpis", "choices", "pr_form", "setup_steps", "setup_form", "decisions"]);
const isDisplay = (part: AnswerPart) => part.type === "ui" && DISPLAYS.has(part.component);

export function textFirst(parts: AnswerPart[]): AnswerPart[] {
  const display = parts.findIndex(isDisplay);
  const lead = parts.findIndex((part) => part.type === "text" && (part.text.trim() || part.replaced));
  if (display < 0 || lead < 0 || lead < display) return parts;
  const text = parts[lead];
  return [...parts.slice(0, display), text, ...parts.slice(display).filter((part) => part !== text)];
}

// A sentence ends at 。！？!? or at a full stop before a space or the line's end.
function sentences(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];
    if (!/[。！？!?]/.test(char) && !(char === "." && (at + 1 === line.length || /\s/.test(line[at + 1])))) continue;
    let end = at + 1;
    while (end < line.length && /[。！？!?"”’」』）)]/.test(line[end])) end += 1;
    while (end < line.length && /\s/.test(line[end])) end += 1;
    out.push(line.slice(start, end));
    start = end;
    at = end - 1;
  }
  if (start < line.length) out.push(line.slice(start));
  return out;
}
const LIST_MARK = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/;

// The text without some of its sentences; a line left empty goes.
function withoutSentences(text: string, drop: (sentence: string) => boolean) {
  return text.split("\n").flatMap((line) => {
    const all = sentences(line);
    const kept = all.filter((sentence) => !drop(sentence));
    if (kept.length === all.length) return [line];
    const rest = kept.join("").trimEnd();
    return rest.replace(LIST_MARK, "").trim() ? [rest] : [];
  }).join("\n").trim();
}

// A sentence that asks the user something, or tells them to pick from the
// buttons ("Pick one, or…", 请选一个, 请点选…).
const QUESTION = /[?？]["”’」』）)]*\s*$/;
const PICK = /^\s*(?:please\s+)?(?:pick|choose|select|tap|click)\b|\b(?:pick|choose|select)\s+(?:one|an?\s+(?:order|record|item|supplier))\b|请(?:点选|选择|选|从中选)|选一[个张项条家]|点选/i;

// The text without the questions it asks the user: when the answer offers
// buttons to pick from, they ask (2026-11-05: "which record?" three times).
export function withoutQuestions(text: string) {
  // A closing "，请选一张（，或者告诉我订单编号）。" goes, and the sentence it ends stays.
  const trimmed = text.replace(/[，,]\s*(?:请(?:点选|选择|选|从中选)|选一[个张项条家])[^。！？\n]*(?=[。！？]|$)/gm, "");
  return withoutSentences(trimmed, (sentence) => QUESTION.test(sentence) || PICK.test(sentence));
}

const sentenceKey = (sentence: string) => sentence.replace(/[\s*_`]+/g, "").trim();

// Text parts after the first without the sentences an earlier part already
// said (2026-11-05: a Chinese answer wrote its first sentence again after
// the table).
export function withoutRepeats(parts: AnswerPart[]): AnswerPart[] {
  const said = new Set<string>();
  return parts.map((part) => {
    if (part.type !== "text" || !part.text) return part;
    const text = said.size ? withoutSentences(part.text, (sentence) => sentenceKey(sentence).length > 8 && said.has(sentenceKey(sentence))) : part.text;
    for (const line of part.text.split("\n")) for (const sentence of sentences(line)) said.add(sentenceKey(sentence));
    return text === part.text ? part : { ...part, text };
  });
}

// A decision's key is its kind and its record: purchase_order_overdue:PO-1.
const decidedRecord = (key: string) => key.slice(key.indexOf(":") + 1);
// The records an action card holds, by id: the ones its buttons act on.
function cardRecordIds(part: AnswerPart): string[] {
  if (part.type !== "ui") return [];
  const props = part.props as { record?: { ref?: PartRef }; records?: { ref?: PartRef }[]; ref?: PartRef; more?: { ref?: PartRef }[]; keys?: string[] };
  const ids = (rows: ({ ref?: PartRef } | undefined)[] = []) => rows.flatMap((row) => (row?.ref?.id ? [row.ref.id] : []));
  if (part.component === "record_actions") return ids([props.record]);
  if (part.component === "record_batch") return ids(props.records);
  if (["sales_order_actions", "invoice_actions", "rfq_actions", "order_change"].includes(part.component)) return ids([props, ...(props.more || [])]);
  if (part.component === "decisions") return (props.keys || []).map(decidedRecord);
  return [];
}
const NAMES_TABLE = /\btables?\b|\blist(?:ed)?\s+(?:above|below)\b|表格|[上下]表|表[中里]|列表|清单如下/i;

// An answer's parts without a table or list of the very records its action
// card shows and acts on (2026-12-31: two requests to approve came as a list
// and again as the card under it). It stays when the text points to it. A
// record with a card of its own is not a decision card as well: a held
// invoice came twice, the second one to approve or reject on. An order change
// card is no such card: it writes down the supplier's new date, while the
// decision card of a late order holds the message to the supplier.
export function withoutCardRepeats(parts: AnswerPart[]): AnswerPart[] {
  const own = new Set(parts.filter((part) => part.type === "ui" && part.component !== "decisions" && part.component !== "order_change").flatMap(cardRecordIds));
  const once = !own.size ? parts : parts.flatMap((part) => {
    if (part.type !== "ui" || part.component !== "decisions") return [part];
    const { keys = [], ...rest } = part.props as { keys?: string[] };
    const left = keys.filter((key) => !own.has(decidedRecord(key)));
    return left.length === keys.length ? [part] : left.length ? [{ ...part, props: { ...rest, keys: left } } as AnswerPart] : [];
  });
  return withoutTableRepeats(once);
}

function withoutTableRepeats(parts: AnswerPart[]): AnswerPart[] {
  const held = new Set(parts.flatMap(cardRecordIds));
  if (!held.size || parts.some((part) => part.type === "text" && NAMES_TABLE.test(part.text))) return parts;
  return parts.filter((part) => {
    if (part.type !== "ui" || (part.component !== "table" && part.component !== "records")) return true;
    const props = part.props as { columns?: { code: string; kind: string }[]; rows?: Record<string, unknown>[]; more?: boolean; cards?: { ref?: PartRef }[] };
    const subject = props.columns?.find((column) => column.kind === "ref")?.code;
    const ids = part.component === "records" ? (props.cards || []).map((card) => card.ref?.id) : subject && !props.more ? (props.rows || []).map((row) => (row[subject] as PartRef | null)?.id) : [];
    return !ids.length || !ids.every((id) => id && held.has(id));
  });
}

// An answer's parts in the order they streamed, its first text above the
// first table, chart or form, and the follow-up chips last. Text is chipped
// only for the records the server named in this answer (the thread's refs,
// every UI part's refs and those it found each text names); an unknown or
// malformed part is ignored.
export function AnswerParts({ parts, refs = [], latest = true, ...context }: Omit<Context, "refs" | "latest"> & { parts: AnswerPart[]; refs?: PartRef[]; latest?: boolean }) {
  const copy = usePartCopy(context.language);
  const known = [...refs, ...parts.flatMap((part) => part.refs || [])];
  const full: Context = { ...context, refs: known, latest };
  const chips = parts.filter((part) => part.type === "ui" && part.component === "followups").slice(-1);
  // A reopened answer keeps the table, since its card no longer acts.
  const main = withoutRepeats(textFirst(parts.filter((part) => !(part.type === "ui" && part.component === "followups"))));
  const ordered = [...(context.inactive ? main : withoutCardRepeats(main)), ...chips];
  const asking = parts.some((part) => part.type === "ui" && part.component === "choices");
  return (
    <div data-testid="ai-v2-answer" className="space-y-3">
      {ordered.map((part) => {
        if (part.type === "text") {
          const shown = asking ? withoutQuestions(part.text) : part.text;
          // A sentence (or the whole part) the server left out because it
          // read as if something had been done: a short note, apart from the prose.
          const note = part.replaced === "unbacked_action_claim" ? copy.t(shown ? "ai.v2.note.claimSentence" : "ai.v2.note.claimPart") : "";
          if (!note) return shown ? <StreamingText key={part.id} text={shown} flags={part.flags} refs={known} language={full.language} onNavigate={full.onNavigate} /> : null;
          return (
            <div key={part.id} className="space-y-1">
              {shown ? <StreamingText text={shown} flags={part.flags} refs={known} language={full.language} onNavigate={full.onNavigate} /> : null}
              {note ? <p data-testid="ai-v2-claim-note" lang={copy.language} className="text-[12px]" style={{ color: A.gray1 }}>{note}</p> : null}
            </div>
          );
        }
        const render = RENDERERS[part.component];
        if (!render) return null;
        const parsed = safeParsePartProps(part.component, part.props);
        if (!parsed.success) return null;
        // Cards made of a page's own controls read in the answer's language too:
        // it said to click 预留 on a button that read Reserve (2026-12-31).
        return <div key={part.id} data-part-id={part.id} data-component={part.component}><LanguageScope language={context.language}>{render(part, parsed.data as never, full)}</LanguageScope></div>;
      })}
    </div>
  );
}
