import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

const cli = join(resolve(import.meta.dirname, ".."), "node_modules", "playwright", "cli.js");
const child = spawn(process.execPath, [cli, "test", "tests/browser/settings-localization.spec.ts", "tests/browser/settings-effective-permissions.spec.ts", "tests/browser/supplier-form.spec.ts", "tests/browser/item-form.spec.ts", "tests/browser/customer-form.spec.ts", "tests/browser/supplier-tiers.spec.ts", "tests/browser/supplier-insights.spec.ts", "tests/browser/contracts.spec.ts", "tests/browser/home-overview-language.spec.ts", "tests/browser/operations-language.spec.ts", "tests/browser/ai-knowledge-readiness.spec.ts", "tests/browser/price-history.spec.ts", "tests/browser/data-import.spec.ts"], {
  stdio: "inherit",
  env: { ...process.env, PLAYWRIGHT_SETTINGS_DB: "true", PLAYWRIGHT_WORKERS: "1" },
});
child.once("exit", code => process.exit(code ?? 1));
