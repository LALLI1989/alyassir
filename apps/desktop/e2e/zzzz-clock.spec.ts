/**
 * A wrong clock on the server computer (owner decision 28/12/2026) in a real browser: the red bar on
 * every computer, nothing new recorded, back to work when the clock is right or when the manager
 * confirms it with his password. Runs last. Takes the screenshots 48- and 49-.
 */
import { readFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { ar as Texts } from "@alyassir/i18n";

const load = (lang: string) =>
  JSON.parse(readFileSync(new URL(`../../../packages/i18n/src/${lang}.json`, import.meta.url), "utf8")) as typeof Texts;
const ar = load("ar");
const APP_VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
const OUT = new URL("../screenshots/", import.meta.url).pathname;
const API = "http://127.0.0.1:4199";

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 900 } });

const moveClock = async (request: APIRequestContext, minutes: number) => {
  expect((await request.get(`http://127.0.0.1:4198/clock?minutes=${minutes}`)).ok()).toBe(true);
};

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
}

test.afterAll(async ({ request }) => moveClock(request, 0));

test("the clock goes back: red bar, reading works, a new client is refused; right again: back to work", async ({ page, request }) => {
  await moveClock(request, -60);
  const headers = { "x-alyassir-client-version": APP_VERSION };
  const token = (await (await request.post(`${API}/api/auth/login`, { data: { username: "manager", password: "manager-pass" }, headers })).json()).accessToken as string;
  const auth = { ...headers, authorization: `Bearer ${token}` };
  const client = { kind: "individual", fullName: "Horloge TEST", idType: "cin", idNumber: "HT445566", phone: "0664445566" };
  const refused = await request.post(`${API}/api/clients`, { data: client, headers: auth });
  expect(refused.status()).toBe(423);
  expect((await refused.json()).code).toBe("CLOCK_DOUBTFUL");
  expect((await request.get(`${API}/api/clients`, { headers: auth })).status()).toBe(200);

  await signIn(page);
  await expect(page.getByTestId("clock-banner")).toContainText(ar.clock.reasons.back);
  await expect(page.getByTestId("clock-banner")).toContainText(ar.clock.manager);
  await page.screenshot({ path: `${OUT}48-clock.png` });

  // The bar goes away by itself on the open screens.
  await moveClock(request, 1);
  await expect(page.getByTestId("clock-banner")).toHaveCount(0);
});

test("the manager confirms the clock with his password", async ({ page, request }) => {
  await moveClock(request, 45);
  await signIn(page);
  await expect(page.getByTestId("clock-banner")).toContainText(ar.clock.reasons.jump);
  await page.getByRole("button", { name: ar.clock.confirm }).click();
  const dialog = page.getByTestId("clock-dialog");
  await dialog.getByLabel(ar.clock.password).fill("wrong-pass");
  await dialog.getByRole("button", { name: ar.clock.confirmYes }).click();
  await expect(dialog).toContainText(ar.errors.api.WRONG_PASSWORD);
  await page.screenshot({ path: `${OUT}49-clock-confirm.png` });
  await dialog.getByLabel(ar.clock.password).fill("manager-pass");
  await dialog.getByRole("button", { name: ar.clock.confirmYes }).click();
  await expect(page.getByTestId("clock-banner")).toHaveCount(0);
});
