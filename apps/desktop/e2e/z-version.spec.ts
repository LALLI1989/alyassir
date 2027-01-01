/**
 * The yellow bar when this computer and the server carry different versions (owner decision 01/01/2027):
 * it names what must be updated, and never stops the work. Takes the screenshot 50-.
 */
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { ar as Texts } from "@alyassir/i18n";

const ar = JSON.parse(readFileSync(new URL("../../../packages/i18n/src/ar.json", import.meta.url), "utf8")) as typeof Texts;
const APP_VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
const OUT = new URL("../screenshots/", import.meta.url).pathname;

test.use({ viewport: { width: 1280, height: 900 } });

const text = (template: string, server: string) => template.replace("{{here}}", APP_VERSION).replace("{{server}}", server);

async function serverSays(page: Page, serverVersion: string) {
  await page.unroute("**/api/system/info");
  await page.route("**/api/system/info", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), serverVersion } });
  });
}

/** A new sign-in (the page asks for it again after every load), until the server has given its version. */
async function signIn(page: Page) {
  const answered = page.waitForResponse("**/api/system/info");
  await page.goto("/");
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
  await answered;
}

test("a computer older or newer than the server: a yellow bar; the same version: nothing", async ({ page }) => {
  await serverSays(page, APP_VERSION);
  await signIn(page);
  await expect(page.getByTestId("version-banner")).toHaveCount(0);

  await serverSays(page, "9.0.0");
  await signIn(page);
  await expect(page.getByTestId("version-banner")).toHaveText(text(ar.version.updateThisComputer, "9.0.0"));
  await page.screenshot({ path: `${OUT}50-version.png` });

  await serverSays(page, "0.9.0");
  await signIn(page);
  await expect(page.getByTestId("version-banner")).toHaveText(text(ar.version.updateServer, "0.9.0"));
});
