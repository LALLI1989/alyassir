/**
 * The manager's corrections in a real browser (owner decision 05/12/2026): on a policy page, "Correct"
 * on the period moves its start date; "Correct" on a cheque typed 500 MAD records it as 400 MAD. The
 * wrong payment stays, cancelled and marked "correction", next to the right one. Takes the screenshots 32- and 33-.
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

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const shift = (day: string, days: number) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y as number, (m as number) - 1, (d as number) + days)).toISOString().slice(0, 10);
};
const shown = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
}

test("the manager corrects a policy's start date and a payment's amount", async ({ page, request }) => {
  const base = { "x-alyassir-client-version": APP_VERSION };
  const token = (await (await request.post(`${API}/api/auth/login`, { data: { username: "manager", password: "manager-pass" }, headers: base })).json()).accessToken as string;
  const auth = { ...base, authorization: `Bearer ${token}` };
  const catalog = await (await request.get(`${API}/api/insurance/catalog`, { headers: auth })).json();
  const type = catalog.types.find((x: { name: string }) => x.name === "Assurance moto").id as string;
  const duration = catalog.durations.find((d: { months: number }) => d.months === 1).id as string;
  const madeClient = await request.post(`${API}/api/clients`, { headers: auth, data: { kind: "individual", fullName: "Hamid CORRIGE", idType: "cin", idNumber: "CR778899", phone: "0660778899" } });
  expect(madeClient.ok(), await madeClient.text()).toBe(true);
  const client = await madeClient.json();
  const madeVehicle = await request.post(`${API}/api/vehicles`, { headers: auth, data: { clientId: client.id, plateType: "ww", plate: "WW667711", fiscalPower: 5, fuel: "petrol", brand: "Yamaha" } });
  expect(madeVehicle.ok(), await madeVehicle.text()).toBe(true);
  const vehicle = await madeVehicle.json();
  const created = await request.post(`${API}/api/policies`, {
    headers: auth,
    data: { idempotencyKey: crypto.randomUUID(), clientId: client.id, insuranceTypeId: type, policyNumber: "POL-COR-001", coverageDurationId: duration, totalAmountCents: 150_000, isFleet: false, vehicles: [{ vehicleId: vehicle.id, certificateNumber: "ATT-COR-001" }] },
  });
  expect(created.status(), await created.text()).toBe(201);
  const policy = await created.json();
  // A cheque of 500 MAD typed when it was 400 MAD.
  const paid = await request.post(`${API}/api/policies/${policy.id}/payments`, {
    headers: auth,
    data: { idempotencyKey: crypto.randomUUID(), method: "cheque", amountCents: 50_000, cheque: { number: "5566778", bank: "CIH", drawerName: "Hamid CORRIGE", dueDate: shift(today, 5) } },
  });
  expect(paid.ok(), await paid.text()).toBe(true);
  const period = policy.periods[0] as { startDate: string; endDate: string };
  const start = shift(period.startDate, -1);
  const end = shift(period.endDate, -1);

  await signIn(page);
  await page.getByRole("button", { name: ar.modules.policies, exact: true }).click();
  await page.getByLabel(ar.common.search).fill("POL-COR-001");
  await page.getByRole("row", { name: /POL-COR-001/ }).getByRole("button", { name: ar.common.open }).click();
  await expect(page.getByRole("heading", { name: /POL-COR-001/ })).toBeVisible();

  // The period really started the day before.
  await page.getByTestId("correct-period-1").click();
  const policyDialog = page.getByRole("dialog");
  await expect(policyDialog.getByTestId("correct-policy")).toBeVisible();
  await policyDialog.getByLabel(ar.policies.start, { exact: true }).fill(start);
  await policyDialog.getByLabel(ar.policies.end, { exact: true }).fill(end);
  await policyDialog.getByLabel(ar.corrections.reason).fill("تاريخ البداية في الشهادة");
  await policyDialog.getByRole("button", { name: ar.common.confirm }).click();
  await expect(policyDialog).toBeHidden();
  await expect(page.getByText(shown(start)).first()).toBeVisible();

  // The cheque was 400 MAD.
  const payments = page.getByTestId("policy-payments");
  await payments.getByTestId("correct-payment-button").click();
  const payDialog = page.getByRole("dialog");
  await expect(payDialog.getByTestId("correct-payment")).toBeVisible();
  await payDialog.getByLabel(ar.finance.amount, { exact: true }).fill("400");
  await payDialog.getByLabel(ar.corrections.reason).fill("مبلغ الشيك الحقيقي 400 درهم");
  await page.screenshot({ path: `${OUT}32-corrections.png` });
  await payDialog.getByRole("button", { name: ar.common.confirm }).click();
  await expect(payDialog).toBeHidden();
  await expect(payments.getByTestId("correction-mark")).toHaveCount(2);
  await expect(payments.getByRole("row", { name: /400,00/ })).toContainText(ar.finance.paymentStatus.in_collection);
  await expect(payments.getByRole("row", { name: /500,00/ })).toContainText(ar.finance.paymentStatus.cancelled);
  await page.screenshot({ path: `${OUT}33-corrections-done.png` });
});
