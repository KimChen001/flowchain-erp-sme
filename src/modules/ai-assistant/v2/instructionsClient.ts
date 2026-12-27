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
  version: number;
  owner: { id: string; name: string | null };
  mine: boolean;
  lastRun: InstructionRun | null;
  waitingDrafts: { count: number; documents: Array<{ id: string; number: string; supplierName: string | null }> };
  nextRunOn: string | null;
};
// canInstruct: whether this user's role may set one up.
export type InstructionList = { rules: StandingInstruction[]; canInstruct: boolean };
// spec: the instruction as the server read it, limits filled in.
export type InstructionPreview = {
  spec: InstructionSpec;
  fingerprint: string;
  plan: { currency: string; requests: Array<{ supplierId: string; supplierName: string | null; amount: number; lines: unknown[] }>; counts: { leftOut: number } };
};

const path = (id: string, action: string) => `/api/automation-rules/${encodeURIComponent(id)}/${action}`;
const post = <T,>(url: string, body: unknown) => apiJson<T>(url, { method: "POST", body: JSON.stringify(body) });
// What is asked of the server: the rule's own fields alone, or for a new one
// no limits, which the server then sets to the most a run may draft.
type InstructionAsk = Pick<InstructionSpec, "template" | "trigger"> & Partial<InstructionSpec>;
const specOf = ({ template, parameters, trigger, limits }: InstructionAsk): InstructionAsk => ({ template, trigger, ...(parameters ? { parameters } : {}), ...(limits ? { limits } : {}) });

export async function fetchStandingInstructions(): Promise<InstructionList> {
  const reply = await apiJson<Partial<InstructionList>>("/api/automation-rules");
  return { rules: Array.isArray(reply?.rules) ? reply.rules : [], canInstruct: reply?.canInstruct === true };
}

// What it would make from today's records. Saves nothing.
export const previewStandingInstruction = (spec: InstructionAsk) =>
  post<InstructionPreview>("/api/automation-rules/preview", { spec: specOf(spec) });

// Both need the fingerprint of the dry run the user just saw. A new one is
// switched on at once; a changed one stays as it was, on or off.
export const createStandingInstruction = ({ spec, fingerprint }: InstructionPreview) =>
  post<StandingInstruction>("/api/automation-rules", { spec, fingerprint });
export const changeStandingInstruction = (rule: StandingInstruction, { spec, fingerprint }: InstructionPreview) =>
  apiJson<StandingInstruction>(`/api/automation-rules/${encodeURIComponent(rule.id)}`, { method: "PUT", body: JSON.stringify({ spec, fingerprint, expectedVersion: rule.version }) });

export const switchStandingInstruction = (id: string, on: boolean, fingerprint?: string) =>
  post<StandingInstruction>(path(id, "switch"), { on, ...(fingerprint ? { fingerprint } : {}) });

// requestKey names the click, so a click sent twice is one run.
export const runStandingInstruction = (id: string, requestKey: string) => post<InstructionRun>(path(id, "run"), { requestKey });

export type InstructionNews = { code: "ready" | "failed" | "paused"; count: number };

// What a run left for the user, at most one line of each kind: drafts nobody
// has checked yet, a last run that did not finish, an instruction that paused
// itself. Read from how things stand now, so a line goes when it is dealt
// with. An administrator hears only of their own.
export function instructionNews(rules?: StandingInstruction[] | null): InstructionNews[] {
  const mine = (rules || []).filter((rule) => rule.mine);
  const ready = mine.reduce((sum, rule) => sum + rule.waitingDrafts.count, 0);
  const failed = mine.filter((rule) => rule.state === "on" && rule.lastRun?.state === "failed").length;
  const paused = mine.filter((rule) => rule.state === "paused").length;
  return ([{ code: "ready", count: ready }, { code: "failed", count: failed }, { code: "paused", count: paused }] as InstructionNews[]).filter((line) => line.count > 0);
}
