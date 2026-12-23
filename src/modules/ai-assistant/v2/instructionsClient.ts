import { apiJson } from "../../../lib/api-client";

// The user's standing instructions (server/routes/automation-rules.routes.mjs,
// docs/ai-onboarding-and-automation-design.md §4): the list, the dry run that
// switching one on or running it now asks for, and the lines the assistant
// says first when a run left something for them.

export type InstructionTrigger = { frequency: "daily" | "weekly"; weekday: number | null; time: string };
export type InstructionSpec = { template: "reorder_drafts"; parameters: Record<string, never>; trigger: InstructionTrigger; limits: { drafts: number; amount: number } };
export type InstructionLeftOut = { itemId: string; sku: string | null; itemName: string | null; supplierName: string | null; reason: string };
export type InstructionRun = {
  id: string;
  state: "running" | "done" | "failed" | "skipped";
  counts: { requests?: number; leftOut?: number } | null;
  leftOut: InstructionLeftOut[] | null;
  errorCode: string | null;
  startedAt: string;
};
export type StandingInstruction = InstructionSpec & {
  id: string;
  state: "on" | "paused" | "off";
  pauseReason: string | null;
  owner: { id: string; name: string | null };
  mine: boolean;
  lastRun: InstructionRun | null;
  waitingDrafts: { count: number; documents: Array<{ id: string; number: string; supplierName: string | null }> };
  nextRunOn: string | null;
};
export type InstructionPreview = {
  fingerprint: string;
  plan: { currency: string; requests: Array<{ supplierId: string; supplierName: string | null; amount: number; lines: unknown[] }>; counts: { leftOut: number } };
};

const path = (id: string, action: string) => `/api/automation-rules/${encodeURIComponent(id)}/${action}`;
const post = <T,>(url: string, body: unknown) => apiJson<T>(url, { method: "POST", body: JSON.stringify(body) });

export async function fetchStandingInstructions(): Promise<StandingInstruction[]> {
  const reply = await apiJson<{ rules?: StandingInstruction[] }>("/api/automation-rules");
  return Array.isArray(reply?.rules) ? reply.rules : [];
}

// What it would make from today's records. Saves nothing.
export function previewStandingInstruction({ template, parameters, trigger, limits }: InstructionSpec) {
  return post<InstructionPreview>("/api/automation-rules/preview", { spec: { template, parameters, trigger, limits } });
}

export const switchStandingInstruction = (id: string, on: boolean, fingerprint?: string) =>
  post<StandingInstruction>(path(id, "switch"), { on, ...(fingerprint ? { fingerprint } : {}) });

// requestKey names the click, so a click sent twice is one run.
export const runStandingInstruction = (id: string, requestKey: string) => post<InstructionRun>(path(id, "run"), { requestKey });

export type InstructionNews = { code: "ready" | "failed" | "paused"; count: number };

// What a run left for the user, at most one line of each kind: drafts nobody
// has checked yet, a last run that did not finish, an instruction that paused
// itself. Read from how things stand now, so a line goes when it is dealt
// with. An administrator hears only of their own.
export function instructionNews(rules: StandingInstruction[] | null): InstructionNews[] {
  const mine = (rules || []).filter((rule) => rule.mine);
  const ready = mine.reduce((sum, rule) => sum + rule.waitingDrafts.count, 0);
  const failed = mine.filter((rule) => rule.state === "on" && rule.lastRun?.state === "failed").length;
  const paused = mine.filter((rule) => rule.state === "paused").length;
  return ([{ code: "ready", count: ready }, { code: "failed", count: failed }, { code: "paused", count: paused }] as InstructionNews[]).filter((line) => line.count > 0);
}
