/**
 * The two ACAPS registers in a real browser (owner decision 05/12/2026): the manager types a commission rate
 * of 12,5 % on a type, then opens the production register (the commission is computed) and the claims register
 * (the settlement typed on a claim). Takes the screenshots 34- and 35-.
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

test.use({ viewport: { width: 1440, height: 900 } });

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Casablanca", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
}

test("the manager sets a commission rate and opens the production and claims registers", async ({ page, request }) => {
  const base = { "x-alyassir-client-version": APP_VERSION };
  const token = (await (await request.post(`${API}/api/auth/login`, { data: { username: "manager", password: "manager-pass" }, headers: base })).json()).accessToken as string;
  const auth = { ...base, authorization: `Bearer ${token}` };
  const catalog = await (await request.get(`${API}/api/insurance/catalog`, { headers: auth })).json();
  const type = catalog.types.find((x: { name: string }) => x.name === "Assurance moto").id as string;
  const duration = catalog.durations.find((d: { months: number }) => d.months === 1).id as string;
  const madeClient = await request.post(`${API}/api/clients`, { headers: auth, data: { kind: "individual", fullName: "Nadia REGISTRE", idType: "cin", idNumber: "RG552211", phone: "0660552211" } });
  expect(madeClient.ok(), await madeClient.text()).toBe(true);
  const client = await madeClient.json();
  const madeVehicle = await request.post(`${API}/api/vehicles`, { headers: auth, data: { clientId: client.id, plateType: "ww", plate: "WW552211", fiscalPower: 4, fuel: "petrol", brand: "Honda" } });
  expect(madeVehicle.ok(), await madeVehicle.text()).toBe(true);
  const vehicle = await madeVehicle.json();
  const created = await request.post(`${API}/api/policies`, {
    headers: auth,
    data: { idempotencyKey: crypto.randomUUID(), clientId: client.id, insuranceTypeId: type, policyNumber: "POL-REG-001", coverageDurationId: duration, totalAmountCents: 160_000, isFleet: false, vehicles: [{ vehicleId: vehicle.id, certificateNumber: "ATT-REG-001" }] },
  });
  expect(created.status(), await created.text()).toBe(201);
  const policy = await created.json();
  // A claim settled by cheque to the garage, with a recourse.
  const declared = await request.post(`${API}/api/claims`, { headers: auth, data: { policyId: policy.id, accidentDate: today, place: "Rabat" } });
  expect(declared.status(), await declared.text()).toBe(201);
  const claim = await declared.json();
  const settled = await request.patch(`${API}/api/claims/${claim.id}`, {
    headers: auth,
    data: { version: claim.version, claimNumber: "SIN-REG-01", place: "Rabat", compensatedCents: 45_000, beneficiary: "Garage Atlas", settlementReference: "CHQ 552211", settlementDate: today, recourseCents: 10_000, notes: "Expertise faite", status: "processing" },
  });
  expect(settled.ok(), await settled.text()).toBe(true);

  await signIn(page);
  // The rate of "Assurance moto": 12,5 %.
  await page.getByRole("button", { name: ar.shell.insurance, exact: true }).click();
  const rate = page.getByLabel(ar.insurance.commissionOf.replace("{{name}}", "Assurance moto"), { exact: true });
  await rate.fill("12,5");
  await page.getByRole("button", { name: ar.common.save, exact: true }).click();
  await expect(page.getByRole("button", { name: ar.common.save, exact: true })).toBeHidden();
  await expect(rate).toHaveValue("12,5");

  // The production register: 1 600 MAD at 12,5 % is a commission of 200 MAD.
  await page.getByRole("button", { name: ar.modules.reports, exact: true }).click();
  await page.getByLabel(ar.reports.choose).selectOption("production_register");
  await expect(page.getByLabel(ar.reports.filters.commission)).toHaveValue("computed");
  await page.getByRole("button", { name: ar.reports.show }).click();
  const table = page.getByTestId("report-table");
  const line = table.getByRole("row", { name: /POL-REG-001/ });
  await expect(line).toContainText(ar.reports.productionNature.new);
  await expect(line).toContainText("200,00");
  await expect(table).toContainText(ar.reports.columns.commission);
  await page.screenshot({ path: `${OUT}34-production-register.png` });

  // The claims register: the settlement and the recourse typed on the claim.
  await page.getByLabel(ar.reports.choose).selectOption("claims_register");
  await page.getByRole("button", { name: ar.reports.show }).click();
  const claims = page.getByTestId("report-table").getByRole("row", { name: /POL-REG-001/ });
  await expect(claims).toContainText("Garage Atlas");
  await expect(claims).toContainText("450,00");
  await expect(claims).toContainText("SIN-REG-01");
  await page.screenshot({ path: `${OUT}35-claims-register.png` });
});
