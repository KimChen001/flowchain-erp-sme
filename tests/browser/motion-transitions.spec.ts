import { expect, test, type Page } from "@playwright/test";
import { reportMenu } from "./report-page";

// Page content fades in and rises on navigation, the active section tab's
// background slides to the new tab, and drawers and dialogs animate in. At
// rest nothing keeps a transform, so dialogs stay fixed to the viewport. With
// the system's reduced-motion setting, none of it moves.

async function signIn(page: Page) {
  const response = await page.request.post("/api/auth/login", { data: { email: "kim@example.com", name: "Kim", company: "Ignored" } });
  expect(response.ok()).toBeTruthy();
  const session = await response.json();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem("flowchain:auth-token", token);
    localStorage.setItem("flowchain:current-user", JSON.stringify(user));
  }, session);
}

const pageTransform = (page: Page) => page.getByTestId("page-transition").evaluate((element) => getComputedStyle(element).transform);
const pillTab = (page: Page) => page.locator('[data-testid="module-subnav"] a:has(.fc-subnav-pill)');

type PageMount = { path: string; transforms: string[]; done: boolean };

// Runs in the page before the app: from the moment each page-transition
// element mounts, records its computed transform on every style write and
// every frame for 400 ms (twice the page animation), so even a one-frame rise
// shows up. Reading the recording later cannot race the route change.
function recordPageTransitions() {
  const mounts: PageMount[] = [];
  Object.assign(window, { __pageTransitionMounts: mounts });
  const watch = (element: Element) => {
    const mount: PageMount = { path: location.pathname, transforms: [], done: false };
    mounts.push(mount);
    const record = () => {
      if (element.isConnected) mount.transforms.push(getComputedStyle(element).transform);
    };
    record();
    new MutationObserver(record).observe(element, { attributes: true, attributeFilter: ["style"] });
    const start = performance.now();
    const sample = () => {
      record();
      if (performance.now() - start < 400) requestAnimationFrame(sample);
      else mount.done = true;
    };
    requestAnimationFrame(sample);
  };
  new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches('[data-testid="page-transition"]')) watch(node);
        node.querySelectorAll('[data-testid="page-transition"]').forEach(watch);
      }
    }
  }).observe(document, { childList: true, subtree: true });
}

const pageMounts = (page: Page) => page.evaluate(() => (window as unknown as { __pageTransitionMounts: PageMount[] }).__pageTransitionMounts);

// Waits until the page-transition element for `path` has mounted and its
// recording window has closed, and returns every mount recorded so far.
async function settledPageMounts(page: Page, path: string) {
  await expect.poll(async () => (await pageMounts(page)).some((mount) => mount.path === path && mount.done)).toBe(true);
  const mounts = await pageMounts(page);
  return { mounts, current: mounts.find((mount) => mount.path === path && mount.done)! };
}

async function openNextTab(page: Page) {
  await expect(pillTab(page)).toHaveCount(1);
  await expect(pillTab(page)).toHaveAttribute("aria-current", "page");
  const nextTab = page.locator('[data-testid="module-subnav"] a:not([aria-current="page"])').first();
  const nextLabel = (await nextTab.innerText()).trim();
  const nextPath = new URL((await nextTab.getAttribute("href"))!, page.url()).pathname;
  await nextTab.click();
  // The pill now sits on the chosen tab, and only there.
  await expect(pillTab(page)).toHaveText(nextLabel);
  await expect(pillTab(page)).toHaveAttribute("aria-current", "page");
  return nextPath;
}

test("navigation animates in and leaves no transform behind", async ({ page }) => {
  await signIn(page);
  await page.addInitScript(recordPageTransitions);
  await page.goto("/app/procurement/requests");
  await expect(page.getByTestId("page-transition")).toBeVisible();

  const nextPath = await openNextTab(page);
  // The new page mounts lowered and rises: the recording sees the transform
  // that reduced motion must never show.
  const { current } = await settledPageMounts(page, nextPath);
  expect(current.transforms[0]).toMatch(/^matrix\(/);
  // Once the animation settles the content carries no transform.
  await expect.poll(() => pageTransform(page)).toBe("none");
  await expect(page.getByTestId("page-transition")).toHaveCSS("opacity", "1");
  await expect(page.getByTestId("page-transition")).not.toHaveCSS("will-change", /transform/);

  await page.goto("/app/reports/procurement?view=analytics");
  await reportMenu(page, /调整当前视图|Customize view/);
  const drawer = page.getByTestId("dashboard-configuration");
  await expect(drawer).toHaveCSS("animation-name", "fc-drawer-in");
});

test("with reduced motion, navigation and drawers do not move", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  await page.addInitScript(recordPageTransitions);
  await page.goto("/app/procurement/requests");
  const nextPath = await openNextTab(page);
  // Motion skips transforms: from the moment each page mounts, on the first
  // load and after the navigation, its content never carries a transform.
  const { mounts, current } = await settledPageMounts(page, nextPath);
  expect(mounts.map((mount) => mount.path)).toContain("/app/procurement/requests");
  expect(current.transforms.length).toBeGreaterThan(3);
  expect(mounts.flatMap((mount) => mount.transforms).filter((transform) => transform !== "none")).toEqual([]);
  await page.goto("/app/reports/procurement?view=analytics");
  await reportMenu(page, /调整当前视图|Customize view/);
  await expect(page.getByTestId("dashboard-configuration")).toHaveCSS("animation-name", "none");
});

// Back on a list, the reader finds the search, the scroll position and the row
// that was opened; a tab or the menu starts the list anew.
test("a list is shown where it was left, by the browser's Back and by the record's own link", async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 1010, height: 420 });
  await page.goto("/app/master-data/items");
  const main = page.getByTestId("app-main");
  const rows = main.locator("tbody > tr");
  const search = main.getByRole("textbox").first();
  await expect(rows.nth(1)).toBeVisible();
  await search.fill("-");
  const count = await rows.count();
  expect(count).toBeGreaterThan(1);
  const row = rows.nth(count - 1);
  const opened = row.getByRole("link").or(row.getByRole("button")).first();
  const name = (await opened.innerText()).trim();
  await main.evaluate((element) => { element.scrollTop = 160; });
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(80);

  for (const way of ["browser", "link"]) {
    await opened.click();
    await expect(page).toHaveURL(/\/app\/master-data\/items\/./);
    await expect(rows.filter({ hasText: name })).toHaveCount(0);
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0);
    if (way === "browser") await page.goBack();
    else await main.getByRole("button", { name: /^(Back to items|返回物料)$/ }).click();
    await expect(page).toHaveURL(/\/app\/master-data\/items$/);
    await expect(main.locator(".fc-row-return")).toContainText(name);
    await expect(search).toHaveValue("-");
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(80);
    await expect(main.locator(".fc-row-return")).toHaveCount(0);
  }

  // The page's tab is a new start.
  await opened.click();
  await expect(page).toHaveURL(/\/app\/master-data\/items\/./);
  await page.getByTestId("module-subnav").getByRole("link").first().click();
  await expect(rows.nth(1)).toBeVisible();
  await expect(search).toHaveValue("");
  expect(await main.evaluate((element) => element.scrollTop)).toBe(0);
});

test("the browser's Back from a supplier shows the supplier list, not the supplier again", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/master-data/suppliers");
  const main = page.getByTestId("app-main");
  await main.locator("tbody > tr").first().getByRole("button").or(main.locator("tbody > tr").first().getByRole("link")).first().click();
  await expect(page.getByTestId("supplier-detail-header")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/master-data\/suppliers$/);
  await expect(page.getByTestId("supplier-detail-header")).toHaveCount(0);
  await expect(main.locator(".fc-row-return")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("supplier-detail-header")).toHaveCount(0);
});

test("a record opened from a list steps to the next one there, and Back lights the last one seen", async ({ page }) => {
  await signIn(page);
  await page.goto("/app/master-data/items");
  const main = page.getByTestId("app-main");
  const rows = main.locator("tbody > tr");
  await expect(rows.nth(1)).toBeVisible();
  const names = [];
  for (const index of [0, 1]) names.push((await rows.nth(index).getByRole("link").first().innerText()).trim());
  await rows.first().getByRole("link").first().click();
  await expect(page.getByTestId("item-detail-title")).toBeVisible();
  const previous = page.getByTestId("record-previous");
  const next = page.getByTestId("record-next");
  await expect(previous).toBeDisabled();
  await expect(next).toHaveAccessibleName(new RegExp(`^(Next:|下一条：) ${names[1]}$`));
  const first = page.url();

  await next.click();
  await expect(page).not.toHaveURL(first);
  await expect(previous).toHaveAccessibleName(new RegExp(`^(Previous:|上一条：) ${names[0]}$`));
  // K and J step too, each from the record reached so far however fast they follow.
  const second = page.url();
  await page.keyboard.press("k");
  await expect(page).toHaveURL(first);
  await page.keyboard.press("j");
  await expect(page).toHaveURL(second);
  await page.keyboard.press("k");
  await page.keyboard.press("j");
  await expect(previous).toHaveAccessibleName(new RegExp(`^(Previous:|上一条：) ${names[0]}$`));
  await expect(page).toHaveURL(second);

  // One Back for all the steps, to the row of the record seen last.
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/master-data\/items$/);
  await expect(main.locator(".fc-row-return")).toContainText(names[1]);

  // Opened by its address, a record belongs to no list and shows no steps.
  await page.goto(first);
  await expect(page.getByTestId("item-detail-title")).toBeVisible();
  await expect(page.getByTestId("record-steps")).toHaveCount(0);
});
