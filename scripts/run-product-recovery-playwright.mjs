import { spawn } from "node:child_process";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "node_modules", "playwright", "cli.js");
function run(specs, extraEnv = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [cli, "test", ...[specs].flat()], {
      stdio: "inherit",
      env: {
        ...process.env,
        PLAYWRIGHT_PRODUCT_RECOVERY_DB: "true",
        PLAYWRIGHT_WORKERS: "1",
        ...extraEnv,
      },
    });
    child.once("exit", (code) => resolveRun(code ?? 1));
  });
}

// CI runs the phases in groups on separate runners, chosen with
// PRODUCT_RECOVERY_GROUP: "shell" and "assistant" are the phases named here,
// "walkthrough" is every other phase, so a new phase lands in walkthrough
// unless it is added here. Without the variable every phase runs, as locally.
const NAMED_GROUPS = {
  shell: ["shell and routing", "email link sign-in", "outbound read states"],
  assistant: ["supplier performance", "supplier replies", "supplier reply stock", "po document", "reorder list", "english assistant", "assistant v2 showcase"],
};
const GROUPS = ["walkthrough", ...Object.keys(NAMED_GROUPS)];
const groupOf = (name) => Object.keys(NAMED_GROUPS).find((key) => NAMED_GROUPS[key].includes(name)) || "walkthrough";
const group = process.env.PRODUCT_RECOVERY_GROUP || "";
if (group && !GROUPS.includes(group)) {
  console.error(`PRODUCT_RECOVERY_GROUP must be one of ${GROUPS.join(", ")}, not "${group}".`);
  process.exit(2);
}
const selected = (name) => !group || groupOf(name) === group;

// Every phase runs even when an earlier one fails, so one failure cannot hide
// another; the runner exits with the first failing phase's code.
const failures = [];
const ran = [];
async function phase(name, specs, extraEnv) {
  if (!selected(name)) return;
  ran.push(name);
  const code = await run(specs, extraEnv);
  if (code !== 0) failures.push({ name, code });
}

await phase("acceptance", "tests/browser/product-recovery-acceptance.spec.ts");
// The US walkthrough must stay free of Chinese in the English interface, and
// Today lists its work by the report and reorder rules. Contracts are on, as
// in the local walkthrough.
await phase("english walkthrough", ["tests/browser/english-walkthrough.spec.ts", "tests/browser/today-work.spec.ts", "tests/browser/today-conversion-card.spec.ts"], { PLAYWRIGHT_CONTRACTS: "true" });
// The US trial screens (finance, sales, inventory operations on) in English,
// with the walkthrough data and with an empty workspace.
await phase("english trial", "tests/browser/english-trial.spec.ts", { PLAYWRIGHT_US_TRIAL: "true" });
await phase("english trial empty", "tests/browser/english-trial.spec.ts", {
  PLAYWRIGHT_US_TRIAL: "true",
  PLAYWRIGHT_PRODUCT_RECOVERY_EMPTY: "true",
});
// Supplier performance against the original promise, in English.
await phase("supplier performance", ["tests/browser/supplier-performance-english.spec.ts", "tests/browser/supplier-activity.spec.ts"]);
// Supplier replies on an issued order (step 1b of the supplier reply design):
// paste, the card, record. The reading is scripted on the server from a file
// the spec writes, so no model is called; the workspace's AI switch decides
// whether a reply is read.
// Step 2c: the promised dates and replies block on Supplier evaluation, over a
// stubbed reliability read.
await phase("supplier replies", ["tests/browser/supplier-replies.spec.ts", "tests/browser/supplier-reply-card-states.spec.ts", "tests/browser/supplier-reliability.spec.ts"], {
  FLOWCHAIN_SUPPLIER_REPLY_SCRIPTED: join(tmpdir(), `flowchain-supplier-reply-${process.pid}.json`),
  FLOWCHAIN_AI_WORKSPACE_OPT_IN: "required",
});
// The supplier reply card's stock line (#363 §4.6), over stubbed reply and
// stock reads: its own phase, beside the supplier replies one.
await phase("supplier reply stock", "tests/browser/supplier-reply-stock.spec.ts");
// The PO document: printed alone, labels in the document language, figures unchanged.
await phase("po document", "tests/browser/purchase-order-document.spec.ts");
// The reorder list page: ranking, inputs, suggested reorder points and the
// prefilled request, over a stubbed list (signs in as the walkthrough admin).
await phase("reorder list", "tests/browser/inventory-reorder-list.spec.ts");
// The assistant answers the walkthrough prompt chips in English from workspace data.
await phase("english assistant", "tests/browser/ai-assistant-english.spec.ts");
// Assistant v2 on the walkthrough data with the reorder showcase seed: the
// recorded model turns replayed, the in-chat form on the procurement routes.
await phase("assistant v2 showcase", "tests/browser/assistant-v2-showcase.spec.ts", {
  PLAYWRIGHT_ASSISTANT_V2: "true",
  FLOWCHAIN_AI_ASSISTANT_MODE: "assistant_v2",
  FLOWCHAIN_AI_ASSISTANT_SCRIPTED: join(root, "tests", "browser", "fixtures", "assistant-v2", "showcase-turns.json"),
});
// Shell, routing, capability and authorization checks on the walkthrough data.
await phase("shell and routing", [
  "tests/browser/frontend-route-governance.spec.ts",
  "tests/browser/frontend-route-surface-audit.spec.ts",
  "tests/browser/navigation-routing.spec.ts",
  "tests/browser/capability-route-guard.spec.ts",
  "tests/browser/app-layout-width.spec.ts",
  "tests/browser/typography-system.spec.ts",
  "tests/browser/authoritative-mutation-auth.spec.ts",
  "tests/browser/motion-transitions.spec.ts",
  // Days late from the workspace's day, not the browser's (design audit B3).
  "tests/browser/workspace-today.spec.ts",
]);
// Email sign-in end to end, through the local mail outbox.
const outboxPath = join(tmpdir(), `flowchain-mail-outbox-${process.pid}.json`);
await phase("email link sign-in", ["tests/browser/email-link-sign-in.spec.ts", "tests/browser/workspace-invitation.spec.ts"], { FLOWCHAIN_MAIL_OUTBOX_PATH: outboxPath });
await rm(outboxPath, { force: true });
// A workspace with master data only: truthful empty sales list, and Today's
// first-day checklist.
await phase("outbound read states", ["tests/browser/outbound-read-states.spec.ts", "tests/browser/today-first-run.spec.ts"], {
  PLAYWRIGHT_PRODUCT_RECOVERY_EMPTY: "true",
});

if (group) console.log(`Product recovery group ${group}: ${ran.join(", ") || "no phases"}`);
for (const failure of failures) console.error(`Product recovery phase failed: ${failure.name} (exit ${failure.code})`);
process.exit(failures[0]?.code ?? 0);
