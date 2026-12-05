/**
 * Owner decision of 05/12/2026: several windows on one computer, one computer per account.
 * - A right click on a page link offers "open in another window"; that window shares the session (no
 *   second sign-in) and closes when someone signs out.
 * - The same account signed in on a second computer sends the first one back to the sign-in screen,
 *   with its own message.
 * Takes the screenshots 36- to 38-.
 */
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { ar as Texts } from "@alyassir/i18n";

const load = (lang: string) =>
  JSON.parse(readFileSync(new URL(`../../../packages/i18n/src/${lang}.json`, import.meta.url), "utf8")) as typeof Texts;
const ar = load("ar");
const OUT = new URL("../screenshots/", import.meta.url).pathname;

test.use({ viewport: { width: 1280, height: 800 } });

async function signIn(page: Page, address = "/") {
  await page.goto(address);
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
}

test("a right click opens the payments in another window, without signing in again; signing out closes it", async ({ page, context }) => {
  await signIn(page);
  const payments = page.getByRole("button", { name: ar.modules.payments, exact: true });
  await payments.click({ button: "right" });
  const menu = page.getByTestId("open-menu");
  await expect(menu.getByRole("menuitem", { name: ar.shell.openInNewWindow })).toBeVisible();
  await page.screenshot({ path: `${OUT}36-open-in-window.png` });

  const [other] = await Promise.all([context.waitForEvent("page"), menu.getByRole("menuitem", { name: ar.shell.openInNewWindow }).click()]);
  await expect(menu).toBeHidden();
  // The new window is signed in already, on the payments; the first one stays where it was.
  await expect(other.getByTestId("current-user")).toBeVisible();
  await expect(other.getByLabel(ar.login.password)).toHaveCount(0);
  await expect(other.getByRole("button", { name: ar.modules.payments, exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: ar.shell.home, exact: true })).toHaveAttribute("aria-current", "page");
  await other.screenshot({ path: `${OUT}37-second-window.png` });

  // The policies too, from the other window; both windows keep working.
  await other.getByRole("button", { name: ar.modules.policies, exact: true }).click();
  await expect(other.getByRole("button", { name: ar.modules.policies, exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: ar.modules.clients, exact: true }).click();
  await expect(page.getByRole("button", { name: ar.modules.clients, exact: true })).toHaveAttribute("aria-current", "page");

  // Signing out in the first window closes the other one.
  const closed = other.waitForEvent("close");
  await page.getByRole("button", { name: ar.shell.logout }).click();
  await closed;
  await expect(page.getByLabel(ar.login.password)).toBeVisible();
});

test("the same account on a second computer: the first one goes back to the sign-in screen with its message", async ({ page, browser }) => {
  await signIn(page);
  // Another computer: its own browser storage, the same account.
  const elsewhere = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const second = await elsewhere.newPage();
    await signIn(second, `${new URL(page.url()).origin}/`);
    await expect(page.getByTestId("session-ended")).toHaveText(ar.login.signedInElsewhere, { timeout: 20_000 });
    await expect(page.getByLabel(ar.login.password)).toBeVisible();
    await page.screenshot({ path: `${OUT}38-signed-in-elsewhere.png` });
    // The second computer keeps working.
    await second.getByRole("button", { name: ar.modules.clients, exact: true }).click();
    await expect(second.getByTestId("current-user")).toBeVisible();
  } finally {
    await elsewhere.close();
  }
});
