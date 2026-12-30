import { expect, test } from "@playwright/test";

test.setTimeout(120_000);

async function login(request: any) {
  const response = await request.post("/api/auth/login", { data: { email: "admin@example.com", name: "Ignored", company: "Ignored" } });
  expect(response.ok()).toBeTruthy();
  return response.json();
}
async function session(page: any, value: any) {
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, value);
}
const zhNavigation = ["我的资料", "公司与工作区", "用户与角色", "仓库与权限", "系统就绪状态", "编号规则", "复核策略", "AI 助手", "操作日志"];
const enNavigation = ["My profile", "Company & workspace", "Users & roles", "Warehouses & access", "System readiness", "Numbering rules", "Review policies", "AI assistant", "Audit log"];

async function expectNavigation(page: any, labels: string[], rejected: string[]) {
  const nav = page.getByTestId("module-subnav");
  await expect(nav).toBeVisible();
  for (const label of labels) await expect(nav.getByRole("link", { name: label, exact: true })).toBeVisible();
  for (const label of [...rejected, "高级设置", "Advanced settings"]) {
    await expect(nav.getByText(label, { exact: true })).toHaveCount(0);
  }
}

test("workspace language, locale, timezone, persistence, and disabled capability remain independent", async ({ page, request }) => {
  await session(page, await login(request));
  await page.goto("/app/settings/profile");
  await expectNavigation(page, zhNavigation, ["My profile", "Workspace", "Pilot Users", "Warehouses & access", "Pilot Setup Status"]);

  await page.getByLabel("界面语言", { exact: true }).selectOption("en-US");
  await page.getByTestId("settings-save").click();
  await expect(page.getByRole("heading", { name: "My profile", exact: true })).toBeVisible();
  await expectNavigation(page, enNavigation, ["我的资料", "公司与工作区", "用户与角色", "仓库与权限", "系统就绪状态"]);
  await page.reload();
  await expectNavigation(page, enNavigation, ["我的资料", "公司与工作区"]);
  await expect(page.getByLabel("Interface language", { exact: true })).toHaveValue("en-US");

  await page.getByRole("link", { name: "Company & workspace" }).click();
  const beforePreview = await page.getByTestId("locale-format-preview").innerText();
  await page.getByLabel("Regional format", { exact: true }).selectOption("en-US");
  await page.getByLabel("Timezone", { exact: true }).selectOption("America/Los_Angeles");
  await page.getByLabel("Default interface language", { exact: true }).selectOption("zh-CN");
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("locale-format-preview")).not.toHaveText(beforePreview);
  await expect(page.getByRole("heading", { name: "Company & workspace", exact: true })).toBeVisible();
  await expect(page.getByLabel("Timezone", { exact: true })).toHaveValue("America/Los_Angeles");
  await expect(page.getByLabel("Regional format", { exact: true })).toHaveValue("en-US");
  await page.reload();
  await expect(page.getByLabel("Timezone", { exact: true })).toHaveValue("America/Los_Angeles");
  await expect(page.getByLabel("Regional format", { exact: true })).toHaveValue("en-US");
  await expectNavigation(page, enNavigation, ["公司与工作区"]);

  await page.getByRole("link", { name: "My profile" }).click();
  await page.getByLabel("Interface language", { exact: true }).selectOption("");
  await page.getByTestId("settings-save").click();
  await expect(page.getByRole("heading", { name: "我的资料", exact: true })).toBeVisible();
  await expectNavigation(page, zhNavigation, ["My profile", "Company & workspace"]);

  await page.getByRole("link", { name: "公司与工作区" }).click();
  await page.getByLabel("默认界面语言", { exact: true }).selectOption("en-US");
  await page.getByTestId("settings-save").click();
  await expect(page.getByRole("heading", { name: "Company & workspace", exact: true })).toBeVisible();
  await page.goto("/app/finance");
  await expect(page.getByTestId("capability-route-blocked")).toContainText("Page not available");
  await expect(page.getByTestId("capability-route-blocked")).toContainText("You have access, but this feature is turned off for this workspace.");
  await expect(page.getByTestId("capability-route-blocked")).not.toContainText("当前不可进入");
});

async function forceLanguage(page: any, language: "en-US" | "zh-CN") {
  await page.route("**/api/me/localization", (route: any) => route.fulfill({ json: {
    effectiveLanguage: language, languagePreference: language, defaultLanguage: "en-US", locale: "en-US", timezone: "America/New_York",
  } }));
}

test("settings pages show what FlowChain reads: switches save as they are moved, fields with Save", async ({ page, request }) => {
  const value = await login(request);
  await session(page, value);
  await forceLanguage(page, "en-US");
  const auth = { headers: { authorization: `Bearer ${value.token}` } };
  const before = await (await request.get("/api/settings-runtime", auth)).json();

  // Numbering (owner decisions 2026-11-04): one line per document type, only
  // the prefix editable. Save comes with the first change.
  await page.goto("/app/settings/numbering");
  const salesOrderRule = page.getByTestId("settings-numbering-rule-NUM-SO");
  await expect(salesOrderRule).toContainText("Sales Order");
  await expect(salesOrderRule).toContainText(/SO-\d{6}-0001/);
  for (const id of ["NUM-PO", "NUM-RR", "NUM-CM"]) await expect(page.getByTestId(`settings-numbering-rule-${id}`)).toBeVisible();
  await expect(page.getByTestId("settings-save")).toHaveCount(0);
  const prefix = page.getByLabel("Prefix for Sales Order", { exact: true });
  await prefix.fill("po");
  await expect(salesOrderRule).toContainText("Another document type uses this prefix");
  await expect(page.getByTestId("settings-numbering-rule-NUM-PO")).not.toContainText("Another document type uses this prefix");
  await page.getByTestId("settings-save").click();
  await expect(prefix).toBeFocused();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(prefix).toHaveValue("SO");
  await expect(page.getByTestId("settings-save")).toHaveCount(0);

  // The assistant's switch saves as it is moved. This server has no model
  // configured, and says so.
  await page.goto("/app/settings/ai");
  await expect(page.getByTestId("settings-ai")).toContainText("Use in this workspace");
  await expect(page.getByTestId("settings-ai-model-status")).toContainText("No AI model is configured on this server.");
  // What is sent to the model is one click away.
  await expect(page.getByText("never contact emails or phone numbers")).toHaveCount(0);
  await page.getByRole("button", { name: "Open What is sent and what is kept" }).click();
  await expect(page.getByText("never contact emails or phone numbers")).toBeVisible();
  const toggle = page.getByRole("switch", { name: "Use in this workspace", exact: true });
  await expect(toggle).not.toBeChecked();
  const switched = page.waitForResponse((response: any) => response.url().endsWith("/api/settings-runtime/ai") && response.request().method() === "PATCH");
  await toggle.check();
  expect((await switched).status()).toBe(200);
  await expect(page.getByTestId("settings-save")).toHaveCount(0);
  await page.reload();
  await expect(toggle).toBeChecked();
  const aiAfter = (await (await request.get("/api/settings-runtime", auth)).json()).ai;
  expect(aiAfter.modelAssistEnabled).toBe(true);
  expect(aiAfter.capabilities).toEqual(before.ai.capabilities);
  // Switch it back off for the specs that share this workspace.
  expect((await request.patch("/api/settings-runtime/ai", { ...auth, data: { settings: { ...aiAfter, modelAssistEnabled: false } } })).status()).toBe(200);

  await page.goto("/app/settings/review");
  const tolerances = page.getByTestId("settings-review-tolerances");
  await expect(tolerances).toContainText("Invoice matching tolerances");
  // A switch the server refuses goes back, with the reason under it.
  const approves = page.getByRole("switch", { name: "Approve purchase orders with their request", exact: true });
  await expect(approves).toBeChecked();
  await page.route("**/api/settings-runtime/review", (route: any) => route.fulfill({ status: 403, json: { code: "PERMISSION_DENIED", message: "server words" } }), { times: 1 });
  await approves.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("alert")).not.toContainText("server words");
  await expect(approves).toBeChecked();

  const percentage = page.getByLabel("Unit price (%)", { exact: true });
  await percentage.fill("150");
  await expect(tolerances).toContainText("Enter a percentage from 0 to 100 with up to 4 decimal places.");
  await page.getByTestId("settings-save").click();
  await expect(percentage).toBeFocused();
  await percentage.fill("2.5");
  await page.getByLabel("Line amount", { exact: true }).fill("10");
  await page.getByTestId("settings-save").click();
  await expect(page.getByRole("status")).toContainText("Saved at");
  await page.reload();
  await expect(page.getByLabel("Unit price (%)", { exact: true })).toHaveValue("2.5");
  await expect(page.getByLabel("Line amount", { exact: true })).toHaveValue("10");

  // The stored values three-way match reads changed; everything else is kept.
  const after = await (await request.get("/api/settings-runtime", auth)).json();
  expect(after.review.pricePercentageTolerance).toBe("2.5");
  expect(after.review.amountTolerance).toBe("10");
  expect(after.review.quantityTolerance).toBe(before.review.quantityTolerance);
  expect(after.review.amountThreshold).toBe(before.review.amountThreshold);
  expect(after.review.policies).toEqual(before.review.policies);
  expect(after.numbering).toEqual(before.numbering);

  const rejected = await request.patch("/api/settings-runtime/review", { ...auth, data: { settings: { ...after.review, quantityTolerance: "-1" } } });
  expect(rejected.status()).toBe(400);
  expect((await rejected.json()).code).toBe("REVIEW_TOLERANCE_INVALID");
});

test("the numbering, assistant and review pages are translated into Chinese", async ({ page, request }) => {
  await session(page, await login(request));
  await forceLanguage(page, "zh-CN");
  await page.goto("/app/settings/numbering");
  await expect(page.getByTestId("settings-numbering-rule-NUM-SO")).toContainText("销售订单");
  await expect(page.getByLabel("销售订单前缀", { exact: true })).toHaveValue("SO");
  await page.goto("/app/settings/ai");
  await expect(page.getByRole("switch", { name: "在本工作区使用", exact: true })).toBeVisible();
  await expect(page.getByTestId("settings-ai-model-status")).toContainText("此服务器没有配置 AI 模型");
  await page.goto("/app/settings/review");
  const tolerances = page.getByTestId("settings-review-tolerances");
  await expect(tolerances).toContainText("发票匹配容差");
  await expect(page.getByLabel("单价（%）", { exact: true })).toBeEnabled();
  await expect(page.getByRole("switch", { name: "给逾期订单的供应商发催货邮件", exact: true })).not.toBeChecked();
});
