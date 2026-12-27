import { expect, test } from "@playwright/test";

test.setTimeout(120_000);
const login = async (request: any, email: string) => { const response = await request.post("/api/auth/login", { data: { email, name: "Authorization User", company: "FlowChain Operations" } }); expect(response.ok()).toBeTruthy(); return response.json(); };
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const session = async (page: any, value: any) => page.addInitScript(({ token, user }) => { localStorage.setItem("flowchain:auth-token", token); localStorage.setItem("flowchain:current-user", JSON.stringify(user)); }, value);

test("admin creates a custom multi-role return operator and grants take effect immediately", async ({ page, request }) => {
  const admin = await login(request, "admin@example.com");
  await session(page, admin);
  await page.goto("/app/settings/roles");
  await expect(page.getByTestId("authorization-workbench")).toBeVisible();
  await page.getByTestId("create-role").click();
  await page.getByTestId("confirm-dialog-field").fill("Return Operator");
  await page.getByTestId("confirm-dialog-confirm").click();
  // The new role opens in place, its permissions a line per module.
  await expect(page.getByText("Return Operator", { exact: true }).first()).toBeVisible();
  await page.getByTestId("permission-module-returns").getByRole("button").first().click();
  for (const code of ["returns.posting.read", "returns.posting.prepare", "returns.posting.post"]) {
    await page.getByTestId(`permission-${code}`).check();
  }
  await page.getByTestId("save-role").click();
  await expect(page.getByRole("status")).toContainText("立即生效");
  const rolesResponse = await request.get("/api/authorization/roles", { headers: auth(admin.token) });
  const model = await rolesResponse.json();
  const role = model.roles.find((item: any) => item.name === "Return Operator");
  const viewer = model.users.find((item: any) => item.email === "viewer@example.com");
  const assign = await request.put(`/api/authorization/users/${viewer.id}/roles`, { headers: auth(admin.token), data: { roleIds: [...viewer.roleIds, role.id] } });
  expect(assign.ok()).toBeTruthy();
  const viewerSession = await login(request, "viewer@example.com");
  let contextResponse = await request.get("/api/authorization/context", { headers: auth(viewerSession.token) });
  let context = await contextResponse.json();
  expect(context.effectivePermissions).toContain("returns.posting.post");
  expect(context.effectivePermissions).not.toContain("returns.posting.reverse");
  expect(context.fieldVisibility.finance_amounts.visible).toBeFalsy();
  const deniedWrite = await request.patch(`/api/authorization/roles/${role.id}`, { headers: auth(viewerSession.token), data: { name: "Forged" } });
  expect(deniedWrite.status()).toBe(403);
  const addReverse = await request.patch(`/api/authorization/roles/${role.id}`, { headers: auth(admin.token), data: { permissionCodes: [...role.permissionCodes, "returns.posting.reverse"] } });
  expect(addReverse.ok()).toBeTruthy();
  contextResponse = await request.get("/api/authorization/context", { headers: auth(viewerSession.token) }); context = await contextResponse.json();
  expect(context.effectivePermissions).toContain("returns.posting.reverse");
  const removeReverse = await request.patch(`/api/authorization/roles/${role.id}`, { headers: auth(admin.token), data: { permissionCodes: role.permissionCodes } });
  expect(removeReverse.ok()).toBeTruthy();
  contextResponse = await request.get("/api/authorization/context", { headers: auth(viewerSession.token) }); context = await contextResponse.json();
  expect(context.effectivePermissions).not.toContain("returns.posting.reverse");
  await page.reload();
  await expect(page.getByText("Return Operator", { exact: true }).first()).toBeVisible();
});

test("last role administrator is protected and capability denial is distinct", async ({ page, request }) => {
  const admin = await login(request, "admin@example.com");
  const roles = await (await request.get("/api/authorization/roles", { headers: auth(admin.token) })).json();
  const current = roles.users.find((item: any) => item.email === "admin@example.com");
  const blocked = await request.put(`/api/authorization/users/${current.id}/roles`, { headers: auth(admin.token), data: { roleIds: [] } });
  expect(blocked.status()).toBe(409);
  await session(page, admin); await page.goto("/app/inventory/returns");
  await expect(page.getByTestId("capability-route-blocked")).toBeVisible();
  await expect(page.getByTestId("authorization-route-denied")).toHaveCount(0);
});

test("admin grants a master data code from the permission matrix and it decides the write", async ({ page, request }) => {
  const admin = await login(request, "admin@example.com");
  await session(page, admin);
  await page.goto("/app/settings/roles");
  await expect(page.getByTestId("authorization-workbench")).toBeVisible();
  await page.getByTestId("create-role").click();
  await page.getByTestId("confirm-dialog-field").fill("Supplier Steward");
  await page.getByTestId("confirm-dialog-confirm").click();
  // The master data codes have their own line under the role. A new role
  // allows none of them.
  const group = page.getByTestId("permission-module-master_data");
  await expect(group.getByRole("heading", { name: /^(Master data|基础资料)$/ })).toBeVisible();
  await expect(group).toContainText(/0 (of|\/) 4/);
  await group.getByRole("button").first().click();
  await expect(group.getByTestId("permission-master_data.item.manage")).toBeVisible();
  await expect(group.getByTestId("permission-master_data.customer.manage")).toBeVisible();
  await group.getByTestId("permission-master_data.supplier.manage").check();
  await expect(group).toContainText(/1 (of|\/) 4/);
  // Closed before it is saved, the role keeps the tick and says so.
  const roleRow = page.locator('li[data-testid^="role-"]').filter({ hasText: "Supplier Steward" });
  await expect(roleRow).toContainText(/Not saved|未保存/);
  await roleRow.getByRole("button").first().click();
  await expect(page.getByTestId("save-role")).toHaveCount(0);
  await roleRow.getByRole("button").first().click();
  await page.getByTestId("save-role").click();
  await expect(page.getByRole("status")).toContainText(/立即生效|effective immediately/);
  const model = await (await request.get("/api/authorization/roles", { headers: auth(admin.token) })).json();
  const role = model.roles.find((item: any) => item.name === "Supplier Steward");
  expect(role.permissionCodes).toEqual(["master_data.supplier.manage"]);
  await expect(roleRow).not.toContainText(/Not saved|未保存/);

  const supplier = (name: string) => ({ supplierCode: `STEWARD-${Date.now()}`, supplierName: name, defaultCurrency: "USD" });
  const before = await login(request, "viewer@example.com");
  expect((await request.post("/api/master-data/suppliers", { headers: auth(before.token), data: supplier("Denied") })).status()).toBe(403);
  const viewer = model.users.find((item: any) => item.email === "viewer@example.com");
  const assign = await request.put(`/api/authorization/users/${viewer.id}/roles`, { headers: auth(admin.token), data: { roleIds: [...viewer.roleIds, role.id] } });
  expect(assign.ok()).toBeTruthy();
  // The role change ended the viewer's sessions.
  const after = await login(request, "viewer@example.com");
  expect((await request.post("/api/master-data/suppliers", { headers: auth(after.token), data: supplier("Steward Supplier") })).status()).toBe(201);
  expect((await request.post("/api/master-data/customers", { headers: auth(after.token), data: { code: `STEWARD-${Date.now()}`, name: "Denied" } })).status()).toBe(403);
});

test("a member opens to their roles, and permissions are found by name", async ({ page, request }) => {
  const admin = await login(request, "admin@example.com");
  const created = await request.post("/api/authorization/roles", { headers: auth(admin.token), data: { name: "Dock Helper" } });
  expect(created.ok()).toBeTruthy();
  await session(page, admin);
  await page.setViewportSize({ width: 728, height: 900 });
  await page.goto("/app/settings/roles");
  // Each member is one line with the roles they hold; opened, the roles are ticked there.
  const member = page.getByTestId("member-viewer@example.com");
  await expect(member).not.toContainText("Dock Helper");
  await member.getByRole("button").first().click();
  await member.getByLabel("viewer@example.com Dock Helper").click();
  await page.getByTestId("role-assignment-dialog-confirm").click();
  await expect(member.getByLabel("viewer@example.com Dock Helper")).toBeChecked();
  await member.getByRole("button").first().click();
  await expect(member).toContainText("Dock Helper");
  // Nothing on the page is wider than half a laptop screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  const row = page.locator('li[data-testid^="role-"]').filter({ hasText: "Dock Helper" });
  await expect(row).toContainText(/1 (member|名成员)/);
  await row.getByRole("button").first().click();
  await row.getByRole("searchbox").fill("contracts");
  await expect(row.getByTestId("permission-contracts.contract.read")).toBeVisible();
  await expect(row.locator('[data-testid^="permission-module-"]')).toHaveCount(1);
  await row.getByRole("searchbox").fill("no such permission");
  await expect(row.getByText(/No permission matches|没有匹配的权限/)).toBeVisible();
});
