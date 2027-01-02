/**
 * Settling a month with an insurer in a real browser (owner decision 03/12/2026): from the accounts,
 * "Payment to an insurer" opens the settlement page; RMA and this month; two policies ticked; "Pay the
 * insurer"; the amount typed by hand. The two disappear from the list and the bank movement names the
 * month and the two policies. Takes the screenshot 30-.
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

test("a month settled with RMA: two policies ticked, the amount typed, both paid", async ({ page, request }) => {
  const base = { "x-alyassir-client-version": APP_VERSION };
  const token = (await (await request.post(`${API}/api/auth/login`, { data: { username: "manager", password: "manager-pass" }, headers: base })).json()).accessToken as string;
  const auth = { ...base, authorization: `Bearer ${token}` };
  const catalog = await (await request.get(`${API}/api/insurance/catalog`, { headers: auth })).json();
  const type = catalog.types.find((x: { name: string }) => x.name === "Assurance moto").id as string;
  const duration = catalog.durations.find((d: { months: number }) => d.months === 1).id as string;
  // Two RMA policies starting today, so in this month.
  for (const [i, amount] of [120_000, 130_000].entries()) {
    const n = `8${i + 1}`;
    const client = await (await request.post(`${API}/api/clients`, { headers: auth, data: { kind: "individual", fullName: `Rachid REM${n}`, idType: "cin", idNumber: `RM4455${n}`, phone: `06600000${n}` } })).json();
    const vehicle = await (await request.post(`${API}/api/vehicles`, { headers: auth, data: { clientId: client.id, plateType: "ww", plate: `WW4455${n}`, fiscalPower: 5, fuel: "petrol", brand: "Yamaha" } })).json();
    const created = await request.post(`${API}/api/policies`, {
      headers: auth,
      data: { idempotencyKey: crypto.randomUUID(), clientId: client.id, insuranceTypeId: type, policyNumber: `POL-REM-00${i + 1}`, coverageDurationId: duration, totalAmountCents: amount, isFleet: false, vehicles: [{ vehicleId: vehicle.id, certificateNumber: `ATT-REM-00${i + 1}` }] },
    });
    expect(created.status()).toBe(201);
  }
  expect((await request.put(`${API}/api/accounts/bank-negative`, { headers: auth, data: { allow: true } })).ok()).toBe(true);
  const month = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit" }).format(new Date());
  const shown = `${month.slice(5, 7)}/${month.slice(0, 4)}`;

  await signIn(page);
  await page.getByRole("button", { name: ar.shell.accounts, exact: true }).click();
  await page.getByRole("button", { name: ar.cash.payInsurer, exact: true }).click();
  await expect(page.getByRole("heading", { name: ar.remittancePage.title })).toBeVisible();
  await expect(page.getByText(ar.remittancePage.choose)).toBeVisible();
  await page.getByLabel(ar.policies.insurer, { exact: true }).selectOption({ label: "RMA" });
  await page.getByLabel(ar.remittancePage.month, { exact: true }).fill(month);
  await page.getByLabel(ar.common.search, { exact: true }).fill("POL-REM-");
  await expect(page.getByRole("row", { name: /POL-REM-00/ })).toHaveCount(2);
  await page.getByLabel(ar.remittancePage.tickAll).click();
  const sum = page.getByTestId("remittance-sum");
  await expect(sum).toContainText(ar.remittancePage.ticked.replace("{{n}}", "2"));
  await expect(sum).toContainText("2 500,00");
  await page.screenshot({ path: `${OUT}30-remittance.png` });

  await page.getByRole("button", { name: ar.remittancePage.pay, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("POL-REM-001");
  await expect(dialog).toContainText("POL-REM-002");
  await expect(dialog).toContainText(shown);
  await dialog.getByLabel(ar.remittancePage.amount).fill("2000");
  await dialog.getByLabel(ar.cash.insurerReference).fill("VIR-E2E-REM");
  await dialog.getByRole("button", { name: ar.common.confirm }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("remittance-paid")).toContainText("RMA");
  await expect(page.getByTestId("remittance-paid")).toContainText("2 000,00");
  await expect(page.getByRole("row", { name: /POL-REM-00/ })).toHaveCount(0);

  // The bank movement names the month and the two policies.
  await page.getByRole("button", { name: ar.remittancePage.back }).click();
  await page.getByTestId("balances").getByRole("button", { name: new RegExp(ar.finance.accounts.bank) }).click();
  const row = page.getByTestId("movements").getByRole("row", { name: /VIR-E2E-REM/ });
  await expect(row).toContainText(ar.cash.forMonth.replace("{{month}}", shown));
  await expect(row).toContainText(ar.cash.periodsLinked.replace("{{n}}", "2"));
  await expect(row).toContainText("2 000,00");
});
