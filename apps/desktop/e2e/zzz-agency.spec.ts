/**
 * The agency's header and the three reports of 10/12/2026 in a real browser: the manager types the e-mail
 * and the ICE; a new receipt shows them with the logo; the renewals, the production summary and one
 * client's statement, printed with the whole header. Runs last (it changes the agency's settings).
 * Takes the screenshots 43- to 47-.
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
/** A small logo (60 x 30, blue and yellow). */
const LOGO =
  "iVBORw0KGgoAAAANSUhEUgAAADwAAAAeCAIAAAD/+uoYAAAAPElEQVR42u3OQQ0AIAwEsPtjEUVzMnsowAI/sqRJBTRr1ziRlpaWln5yOl9IS0tLS0tLS0tLS0tLS49OX2QQ52GdaIEjAAAAAElFTkSuQmCC";

test.use({ viewport: { width: 1440, height: 900 } });

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const shift = (day: string, days: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const fill = (text: string, values: Record<string, string>) => text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => values[k] ?? "");

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
}

test("the agency's whole header on a receipt and on printed reports; renewals, summary and a client's statement", async ({ page, request }) => {
  const base = { "x-alyassir-client-version": APP_VERSION };
  const token = (await (await request.post(`${API}/api/auth/login`, { data: { username: "manager", password: "manager-pass" }, headers: base })).json()).accessToken as string;
  const auth = { ...base, authorization: `Bearer ${token}` };
  const settings = await (await request.get(`${API}/api/settings/agency`, { headers: auth })).json();
  const logo = await request.put(`${API}/api/settings/agency/logo`, { headers: auth, data: { version: settings.version, dataBase64: LOGO } });
  expect(logo.ok(), await logo.text()).toBe(true);

  // A client with a policy renewed at once (all through the API: signing in on the page ends this session).
  const catalog = await (await request.get(`${API}/api/insurance/catalog`, { headers: auth })).json();
  const type = catalog.types.find((x: { name: string }) => x.name === "Assurance moto").id as string;
  const duration = catalog.durations.find((d: { months: number }) => d.months === 1).id as string;
  const madeClient = await request.post(`${API}/api/clients`, { headers: auth, data: { kind: "individual", fullName: "Salma ENTETE", idType: "cin", idNumber: "EN440011", phone: "0660440011" } });
  expect(madeClient.ok(), await madeClient.text()).toBe(true);
  const client = await madeClient.json();
  const madeVehicle = await request.post(`${API}/api/vehicles`, { headers: auth, data: { clientId: client.id, plateType: "ww", plate: "WW440011", fiscalPower: 4, fuel: "petrol", brand: "Peugeot" } });
  expect(madeVehicle.ok(), await madeVehicle.text()).toBe(true);
  const vehicle = await madeVehicle.json();
  const created = await request.post(`${API}/api/policies`, {
    headers: auth,
    data: { idempotencyKey: crypto.randomUUID(), clientId: client.id, insuranceTypeId: type, policyNumber: "POL-ENT-001", coverageDurationId: duration, totalAmountCents: 90_000, isFleet: false, vehicles: [{ vehicleId: vehicle.id, certificateNumber: "ATT-ENT-001" }] },
  });
  expect(created.status(), await created.text()).toBe(201);
  const policy = await created.json();
  const renewed = await request.post(`${API}/api/policies/${policy.id}/renew`, {
    headers: auth,
    data: { idempotencyKey: crypto.randomUUID(), coverageDurationId: duration, totalAmountCents: 90_000, certificates: [{ vehicleId: vehicle.id, certificateNumber: "ATT-ENT-002" }] },
  });
  expect(renewed.ok(), await renewed.text()).toBe(true);

  // The manager types the address, phone, e-mail, licence and ICE.
  await signIn(page);
  await page.getByRole("button", { name: ar.shell.settings, exact: true }).click();
  const form = page.locator("form", { has: page.locator("#email") });
  await form.locator("#address").fill("12 شارع الزرقطوني، الدار البيضاء");
  await form.locator("#phone").fill("0522112233");
  await form.locator("#email").fill("contact@agence");
  await form.locator("#licenseNumber").fill("AG-2026-15");
  await form.locator("#ice").fill("12345");
  await form.getByRole("button", { name: ar.common.save, exact: true }).click();
  await expect(form.getByText(ar.errors.fields.email_format)).toBeVisible();
  await expect(form.getByText(ar.errors.fields.ice_format)).toBeVisible();
  await form.locator("#email").fill("contact@alyassir.ma");
  await form.locator("#ice").fill("001 234 567 000 089");
  await form.getByRole("button", { name: ar.common.save, exact: true }).click();
  await expect(form.getByText(ar.common.saved)).toBeVisible();
  await expect(form.locator("#ice")).toHaveValue("001234567000089");

  // A cheque of 500 MAD: its new receipt shows logo, name, address, phone and e-mail, licence and ICE.
  await page.getByRole("button", { name: ar.modules.policies, exact: true }).click();
  await page.getByLabel(ar.common.search).fill("POL-ENT-001");
  await page.getByRole("row", { name: /POL-ENT-001/ }).getByRole("button", { name: ar.common.open }).click();
  await expect(page.getByRole("heading", { name: /POL-ENT-001/ })).toBeVisible();
  await page.getByRole("button", { name: ar.finance.record }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(ar.finance.method).selectOption("cheque");
  await dialog.getByLabel(ar.finance.amount, { exact: true }).fill("500");
  await dialog.getByLabel(ar.finance.chequeNumber).fill("4400111");
  await dialog.getByLabel(ar.finance.bank).fill("CIH");
  await dialog.getByLabel(ar.finance.drawerName).fill("Salma ENTETE");
  await dialog.getByLabel(ar.finance.chequeDue).fill(shift(today, 5));
  await dialog.getByRole("button", { name: ar.common.confirm }).click();
  const receipt = page.getByTestId("receipt");
  const header = receipt.getByTestId("agency-header");
  await expect(header).toContainText("12 شارع الزرقطوني، الدار البيضاء");
  await expect(header).toContainText("0522112233");
  await expect(header).toContainText("contact@alyassir.ma");
  await expect(header).toContainText(fill(ar.receipt.license, { number: "AG-2026-15" }));
  await expect(header).toContainText(fill(ar.receipt.ice, { number: "001234567000089" }));
  await expect(header.locator("img")).toBeVisible();
  await receipt.screenshot({ path: `${OUT}43-receipt-header.png` });
  await page.keyboard.press("Escape");

  // Renewals around today: the first month of POL-ENT-001 was renewed.
  await page.getByRole("button", { name: ar.modules.reports, exact: true }).click();
  await page.getByLabel(ar.reports.choose).selectOption("renewals");
  await page.locator("#reportFrom").fill(shift(today, -40));
  await page.locator("#reportTo").fill(shift(today, 40));
  await page.getByRole("button", { name: ar.reports.show }).click();
  const table = page.getByTestId("report-table");
  await expect(table.getByRole("row", { name: /POL-ENT-001/ })).toContainText(ar.reports.renewalStatus.renewed);
  await expect(page.getByTestId("report-summary")).toBeVisible();
  await page.screenshot({ path: `${OUT}45-renewals.png` });

  // The production summary of the month: by insurer and type.
  await page.getByLabel(ar.reports.choose).selectOption("production_summary");
  await page.getByRole("button", { name: ar.reports.show }).click();
  await expect(table).toContainText(ar.reports.columns.newIssues);
  await expect(table).toContainText("Assurance moto");
  await page.screenshot({ path: `${OUT}46-production-summary.png` });

  // One client's statement: chosen with the search, then printed with the agency's header.
  await page.getByLabel(ar.reports.choose).selectOption("client_statement");
  await expect(page.getByRole("button", { name: ar.reports.show })).toBeDisabled();
  const chooser = page.getByTestId("report-client");
  await chooser.getByRole("textbox").fill("EN440011");
  await chooser.getByRole("button", { name: /Salma ENTETE/ }).click();
  await expect(chooser).toContainText("Salma ENTETE");
  await page.getByRole("button", { name: ar.reports.show }).click();
  await expect(table.getByRole("row", { name: /POL-ENT-001/ })).toHaveCount(2);
  // The cheque settled the first month: it shows there, the second month is still owed.
  await expect(page.getByTestId("report-totals")).toContainText(/1\s?800,00/);
  await expect(table.getByRole("row", { name: /POL-ENT-001/ }).first()).toContainText("400,00");
  await page.screenshot({ path: `${OUT}47-client-statement.png` });

  await page.emulateMedia({ media: "print" });
  const printed = page.locator(".report-print");
  await expect(printed).toBeVisible();
  await expect(printed.getByTestId("agency-header")).toContainText("contact@alyassir.ma");
  await expect(printed.getByTestId("agency-header")).toContainText(fill(ar.receipt.ice, { number: "001234567000089" }));
  await expect(printed).toContainText(ar.reports.titles.client_statement);
  await expect(printed).toContainText("Salma ENTETE");
  await page.screenshot({ path: `${OUT}44-printed-statement.png`, fullPage: true });
  await page.emulateMedia({ media: "screen" });
});
