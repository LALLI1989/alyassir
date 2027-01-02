/**
 * The search boxes in a real browser (owner decision 04/12/2026): in the debts, a client's name leaves
 * that client's line alone and the total follows; in the reminders, a policy number leaves only that
 * policy's lines. Takes the screenshot 31-.
 */
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { ar as Texts } from "@alyassir/i18n";

const load = (lang: string) =>
  JSON.parse(readFileSync(new URL(`../../../packages/i18n/src/${lang}.json`, import.meta.url), "utf8")) as typeof Texts;
const ar = load("ar");
const APP_VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
const OUT = new URL("../screenshots/", import.meta.url).pathname;
const API = "http://127.0.0.1:4199";

test.use({ viewport: { width: 1280, height: 900 } });

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
}

test("searching the debts and the reminders", async ({ page, request }) => {
  const base = { "x-alyassir-client-version": APP_VERSION };
  const token = (await (await request.post(`${API}/api/auth/login`, { data: { username: "manager", password: "manager-pass" }, headers: base })).json()).accessToken as string;
  const auth = { ...base, authorization: `Bearer ${token}` };
  const catalog = await (await request.get(`${API}/api/insurance/catalog`, { headers: auth })).json();
  const type = catalog.types.find((x: { name: string }) => x.name === "Assurance moto").id as string;
  const duration = catalog.durations.find((d: { months: number }) => d.months === 1).id as string;
  // A policy left unpaid: a debt of 1 100,00.
  const client = await (await request.post(`${API}/api/clients`, { headers: auth, data: { kind: "individual", fullName: "Yassine CHERCHEUR", idType: "cin", idNumber: "SR445591", phone: "0660000091" } })).json();
  const vehicle = await (await request.post(`${API}/api/vehicles`, { headers: auth, data: { clientId: client.id, plateType: "ww", plate: "WW445591", fiscalPower: 5, fuel: "petrol", brand: "Yamaha" } })).json();
  const created = await request.post(`${API}/api/policies`, {
    headers: auth,
    data: { idempotencyKey: crypto.randomUUID(), clientId: client.id, insuranceTypeId: type, policyNumber: "POL-SRCH-001", coverageDurationId: duration, totalAmountCents: 110_000, isFleet: false, vehicles: [{ vehicleId: vehicle.id, certificateNumber: "ATT-SRCH-001" }] },
  });
  expect(created.status()).toBe(201);

  await signIn(page);
  await page.getByRole("button", { name: ar.modules.debts, exact: true }).click();
  const debts = page.getByTestId("debts");
  await page.getByLabel(ar.common.search, { exact: true }).fill("yassine chercheur");
  await expect(debts.getByRole("row")).toHaveCount(2);
  await expect(debts).toContainText("POL-SRCH-001");
  await expect(page.getByTestId("debts-total")).toContainText(ar.finance.totalResults);
  await expect(page.getByTestId("debts-total")).toContainText("1 100,00");
  await page.screenshot({ path: `${OUT}31-debts-search.png` });
  await page.getByLabel(ar.common.search, { exact: true }).fill("zzz-nothing");
  await expect(debts).toContainText(ar.common.noResults);

  await page.getByRole("button", { name: ar.shell.reminders }).click();
  await page.getByLabel(ar.common.search, { exact: true }).fill("POL-SRCH-001");
  await expect(page.getByRole("row", { name: /POL-SRCH-001/ }).first()).toBeVisible();
  await expect(page.locator("tbody tr").filter({ hasNotText: "POL-SRCH-001" })).toHaveCount(0);
  await page.getByLabel(ar.common.search, { exact: true }).fill("zzz-nothing");
  await expect(page.getByText(ar.common.noResults)).toBeVisible();
});
