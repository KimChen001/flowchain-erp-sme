import { apiJson } from "../../../lib/api-client";
import { PROTOCOL_VERSION, safeParseStreamEvent } from "../../../../shared/assistant-protocol.mjs";
import { emptyAssistantV2Message, finishAssistantV2Message, foldAssistantV2Event, type AssistantV2Message } from "./foldEvents";
import type { AssistantV2Event } from "./streamClient";
import type { AnswerLanguage } from "./parts/types";

// The user's saved assistant conversations (server/domain/ai-assistant-v2-conversations.mjs,
// decision V2-12): the list, one conversation, and deleting one. Only the
// signed-in user's own; the server keeps them for 90 days.

export type SavedConversationSummary = { threadId: string; title: string; turns: number; createdAt: string; updatedAt: string };
export type SavedConversationTurn = {
  seq: number;
  messageId: string;
  question: string;
  language: string;
  askedAt: string;
  // The user's access changed since this answer: it is not shown.
  accessChanged: boolean;
  // Its tables, cards and forms were too large to keep.
  trimmed: boolean;
  events: unknown[];
};
export type SavedConversation = { threadId: string; title: string; createdAt: string; updatedAt: string; turns: SavedConversationTurn[] };

// How a saved answer differs from the live one it was.
export type SavedAnswerNote = { accessChanged: boolean; trimmed: boolean };
export type RestoredMessage = { role: "user" | "assistant"; content: string; id?: string; question?: string; v2?: AssistantV2Message; saved?: SavedAnswerNote };

export async function fetchSavedConversations(): Promise<SavedConversationSummary[]> {
  const reply = await apiJson<{ conversations?: SavedConversationSummary[] }>("/api/ai-runtime/conversations");
  return Array.isArray(reply?.conversations) ? reply.conversations : [];
}

export async function fetchSavedConversation(threadId: string): Promise<SavedConversation> {
  const reply = await apiJson<{ conversation: SavedConversation }>(`/api/ai-runtime/conversations/${encodeURIComponent(threadId)}`);
  return reply.conversation;
}

export async function deleteSavedConversation(threadId: string): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/ai-runtime/conversations/${encodeURIComponent(threadId)}`, { method: "DELETE" });
}

const languageOf = (value: string): AnswerLanguage => value === "zh-CN" ? "zh-CN" : "en-US";

// One saved answer as the panel shows it: its events folded as the live
// answer's were, each checked against the stream protocol first (one the
// client cannot read is skipped, as a bad stream line is).
export function savedAnswer(turn: SavedConversationTurn): AssistantV2Message {
  const initial: AssistantV2Message = { ...emptyAssistantV2Message(), language: languageOf(turn.language), messageId: turn.messageId };
  if (turn.accessChanged) return { ...initial, done: true };
  let message = initial;
  (Array.isArray(turn.events) ? turn.events : []).forEach((event, index) => {
    const parsed = safeParseStreamEvent({ ...(event as object), v: PROTOCOL_VERSION, seq: index });
    if (parsed.success) message = foldAssistantV2Event(message, parsed.data as AssistantV2Event);
  });
  return finishAssistantV2Message(message, {});
}

// The panel's messages for a saved conversation: each question, then its answer.
export function restoredMessages(conversation: SavedConversation): RestoredMessage[] {
  return (conversation.turns || []).flatMap((turn) => [
    { role: "user" as const, content: turn.question },
    { role: "assistant" as const, content: "", id: `saved-${conversation.threadId}-${turn.seq}`, question: turn.question, v2: savedAnswer(turn), saved: { accessChanged: Boolean(turn.accessChanged), trimmed: Boolean(turn.trimmed) } },
  ]);
}
