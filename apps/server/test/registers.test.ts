/**
 * The two ACAPS registers (owner decision 05/12/2026) on a real PostgreSQL: the commission rate of a type,
 * the production register (nature of each act, commission computed or empty, collection date, payment to the
 * insurer), the claims register (beneficiary, settlement, recourse), who may open them and their Excel file.
 */
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDay } from "@alyassir/domain";
import type { ClaimDto, ExcelFileDto, InsuranceCatalogDto, RemittanceCandidateDto, ReportDto, ReportsIndexDto } from "@alyassir/shared";
import { MANAGER, createEmployee, startApp, type TestApp } from "./harness";
import { catalog, cert, createClient, createVehicle, mustCreatePolicy, receiveDrawer, setPeriod, setupCatalog, type Setup } from "./fixtures";
import ar from "../../../packages/i18n/src/ar.json";
import fr from "../../../packages/i18n/src/fr.json";

let t: TestApp;
let manager: string;
let s: Setup;

const today = () => businessDay(new Date());
const report = (code: string, body: Record<string, unknown> = {}, token = manager) => t.call("POST", `/api/reports/${code}`, { token, body: { language: "ar", ...body } });
const rowsOf = async (number: string, body: Record<string, unknown> = {}) =>
  ((await report("production_register", body)).body as ReportDto).rows.filter((r) => r.policyNumber === number);

/** A client, a vehicle and a policy of the "Assurance automobile" type (12,5 %), paid in cash or not at all. */
async function insured(amountCents: number, paidCents: number) {
  const client = await createClient(t, manager);
  const vehicle = await createVehicle(t, manager, client);
  const policy = await mustCreatePolicy(t, manager, s, client, [vehicle], {
    totalAmountCents: amountCents,
    ...(paidCents > 0 ? { finance: { payments: [{ method: "cash", amountCents: paidCents }] } } : {}),
  });
  return { client, vehicle, policy };
}

beforeAll(async () => {
  t = await startApp();
  manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
  s = await setupCatalog(t, manager);
  expect((await receiveDrawer(t, manager)).status).toBe(200);
});
afterAll(async () => t.close());

describe("the commission rate of a type (manager, optional)", () => {
  it("12,5 % is kept in basis points; a wrong rate is refused; changing the name keeps it; a new type may carry one", async () => {
    const type = (await catalog(t, manager)).types.find((x) => x.id === s.autoType);
    expect(type?.commissionRateBp).toBeNull();
    const wrong = await t.call("PATCH", `/api/insurance/types/${s.autoType}`, { token: manager, body: { version: type?.version, name: type?.name, commissionRateBp: 10_001 } });
    expect(wrong.status).toBe(400);
    expect(wrong.body.fields?.commissionRateBp).toBe("rate_range");
    const set = await t.call("PATCH", `/api/insurance/types/${s.autoType}`, { token: manager, body: { version: type?.version, name: type?.name, commissionRateBp: 1250 } });
    expect(set.status).toBe(200);
    const after = (set.body as InsuranceCatalogDto).types.find((x) => x.id === s.autoType);
    expect(after?.commissionRateBp).toBe(1250);
    const renamed = await t.call("PATCH", `/api/insurance/types/${s.autoType}`, { token: manager, body: { version: after?.version, name: "Assurance automobile" } });
    expect((renamed.body as InsuranceCatalogDto).types.find((x) => x.id === s.autoType)?.commissionRateBp).toBe(1250);
    const created = await t.call("POST", "/api/insurance/types", { token: manager, body: { insurerId: s.other, name: "Assurance moto", requiresVehicle: true, supportsFleet: false, commissionRateBp: 500 } });
    expect(created.status).toBe(201);
    expect((created.body as InsuranceCatalogDto).types.find((x) => x.name === "Assurance moto")?.commissionRateBp).toBe(500);
  });
});

describe("the production register (ACAPS)", () => {
  let paid: Awaited<ReturnType<typeof insured>>;
  let unpaid: Awaited<ReturnType<typeof insured>>;
  let renewed: Awaited<ReturnType<typeof insured>>;
  let end: string;

  beforeAll(async () => {
    paid = await insured(100_000, 100_000);
    unpaid = await insured(200_000, 0);
    // A vehicle change on the paid policy: 1 000 -> 1 300 MAD, the difference and the fee paid at once.
    const b = await createVehicle(t, manager, paid.client);
    const change = await t.call("POST", `/api/policies/${paid.policy.id}/vehicle-change`, {
      token: manager,
      body: { idempotencyKey: randomUUID(), oldVehicleId: paid.vehicle, newVehicleId: b, certificateNumber: cert(), oldPriceCents: 100_000, newPriceCents: 130_000, reason: "باع المركبة" },
    });
    expect(change.status).toBe(200);
    // A renewal: the period ends in 5 days, the new one starts the day after and is not paid yet.
    renewed = await insured(50_000, 50_000);
    end = addDays(today(), 5);
    await setPeriod(t, renewed.policy.id, addDays(end, -364), end, 24 * 400);
    const renewal = await t.call("POST", `/api/policies/${renewed.policy.id}/renew`, {
      token: manager,
      body: { idempotencyKey: randomUUID(), coverageDurationId: s.months12, totalAmountCents: 120_000, certificates: [{ vehicleId: renewed.vehicle, certificateNumber: cert() }] },
    });
    expect(renewal.status).toBe(200);
  });

  it("one line per act: new issue, avenant and renewal, with the premium, the commission and the collection date", async () => {
    const [issue, avenant] = await rowsOf(paid.policy.policyNumber);
    expect(issue).toMatchObject({ opDate: today(), nature: ar.reports.productionNature.new, effectiveDate: today(), premium: 100_000, commission: 12_500, collectedOn: today() });
    expect(issue?.insuranceCategory).toBe("Assurance automobile");
    expect(issue?.subscriber).toBeTruthy();
    // The avenant: its premium is the price difference, collected today with its fee.
    expect(avenant).toMatchObject({ opDate: today(), nature: ar.reports.productionNature.avenant, premium: 30_000, commission: 3_750, collectedOn: today() });
    // Not paid: no collection date.
    expect(await rowsOf(unpaid.policy.policyNumber)).toEqual([expect.objectContaining({ premium: 200_000, commission: 25_000, collectedOn: null })]);
    // The renewal is entered today and takes effect the day after the end.
    const renewal = (await rowsOf(renewed.policy.policyNumber)).find((r) => r.nature === ar.reports.productionNature.renewal);
    expect(renewal).toMatchObject({ opDate: today(), effectiveDate: addDays(end, 1), premium: 120_000, commission: 15_000, collectedOn: null });
    // The totals add up the lines.
    const all = (await report("production_register")).body as ReportDto;
    const sum = (key: string) => all.rows.reduce((n, r) => n + (typeof r[key] === "number" ? (r[key] as number) : 0), 0);
    expect(all.totals).toEqual({ premium: sum("premium"), commission: sum("commission") });
    expect(all.subtitle).toContain(ar.reports.commissionModes.computed);
  });

  it("the commission column may be left empty, to write by hand; the French names are the register's", async () => {
    const empty = (await report("production_register", { commission: "empty" })).body as ReportDto;
    expect(empty.rows.length).toBeGreaterThan(0);
    expect(empty.rows.every((r) => r.commission === null)).toBe(true);
    expect(empty.totals).not.toHaveProperty("commission");
    expect(empty.subtitle).toContain(ar.reports.commissionModes.empty);
    const french = (await report("production_register", { language: "fr" })).body as ReportDto;
    expect(french.title).toBe("Registre des actes de production");
    expect(french.columns.find((c) => c.key === "premium")?.label).toBe(fr.reports.columns.premium);
    expect(french.rows.find((r) => r.policyNumber === paid.policy.policyNumber)?.nature).toBe("Affaire nouvelle");
    // A type without a rate: the commission stays empty even when computed.
    const other = await t.call("PATCH", `/api/insurance/types/${s.autoType}`, {
      token: manager,
      body: { version: (await catalog(t, manager)).types.find((x) => x.id === s.autoType)?.version, name: "Assurance automobile", commissionRateBp: null },
    });
    expect(other.status).toBe(200);
    expect((await rowsOf(unpaid.policy.policyNumber))[0]?.commission).toBeNull();
    const back = (await catalog(t, manager)).types.find((x) => x.id === s.autoType);
    await t.call("PATCH", `/api/insurance/types/${s.autoType}`, { token: manager, body: { version: back?.version, name: "Assurance automobile", commissionRateBp: 1250 } });
  });

  it("the payment to the insurer that covers the period: its reference, amount and date", async () => {
    const month = today().slice(0, 7);
    const list = (await t.call("GET", `/api/accounts/insurer-payments/candidates?insurerId=${s.rma}&month=${month}&earlier=true`, { token: manager })).body as RemittanceCandidateDto[];
    const period = list.find((c) => c.policyId === paid.policy.id);
    expect(period).toBeTruthy();
    const pay = await t.call("POST", "/api/accounts/insurer-payments", {
      token: manager,
      body: { idempotencyKey: randomUUID(), insurerId: s.rma, account: "drawer", amountCents: 70_000, reference: "VIR-ACAPS", coversMonth: month, periodIds: [period?.periodId] },
    });
    expect(pay.status).toBe(200);
    const [issue, avenant] = await rowsOf(paid.policy.policyNumber);
    expect(issue).toMatchObject({ remitReference: "VIR-ACAPS", remitAmount: 70_000, remitDate: today() });
    expect(avenant).toMatchObject({ remitReference: null, remitAmount: null, remitDate: null });
    expect((await rowsOf(unpaid.policy.policyNumber))[0]?.remitReference).toBeNull();
    // Another insurer's register is empty of these policies.
    expect(((await report("production_register", { insurerId: s.other })).body as ReportDto).rows).toHaveLength(0);
  });

  it("Excel: the same columns as on the screen, in French", async () => {
    const res = await t.call("POST", "/api/reports/production_register/excel", { token: manager, body: { language: "fr", commission: "empty" } });
    expect(res.status).toBe(200);
    const file = res.body as ExcelFileDto;
    expect(file.fileName).toMatch(/^production_register-\d{4}-\d{2}-\d{2}\.xlsx$/);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(file.dataBase64, "base64") as unknown as ArrayBuffer);
    const sheet = book.worksheets[0];
    // The agency's header comes first (10/12/2026): the title and the column names are found.
    const rowOf = (value: unknown) => {
      for (let i = 1; i <= (sheet?.rowCount ?? 0); i++) if ((sheet?.getRow(i).values as unknown[]).includes(value)) return i;
      return -1;
    };
    expect(rowOf(fr.reports.titles.production_register)).toBeGreaterThan(0);
    const header = (sheet?.getRow(rowOf(fr.reports.columns.opDate)).values as unknown[]).slice(1);
    const screen = ((await report("production_register", { language: "fr" })).body as ReportDto).columns.map((c) => c.label);
    expect(header).toEqual(screen);
  });
});

describe("the claims register (ACAPS annex 3)", () => {
  it("beneficiary, settlement and recourse; the line is dated by the settlement, or by the declaration until then", async () => {
    const { policy } = await insured(90_000, 90_000);
    const made = await t.call("POST", "/api/claims", { token: manager, body: { policyId: policy.id, accidentDate: today(), place: "Casablanca", description: "Choc arrière" } });
    expect(made.status).toBe(201);
    const claim = made.body as ClaimDto;
    expect(claim).toMatchObject({ beneficiary: "", settlementReference: "", settlementDate: null, recourseCents: null });
    const open = ((await report("claims_register")).body as ReportDto).rows.find((r) => r.policyNumber === policy.policyNumber);
    expect(open).toMatchObject({ opDate: today(), accidentDate: today(), declarationReceived: today(), beneficiary: null, settlementAmount: null, settlementDate: null });

    const body = {
      version: claim.version,
      claimNumber: "SIN-778",
      place: "Casablanca",
      description: "Choc arrière",
      requestedCents: 100_000,
      compensatedCents: 80_000,
      beneficiary: "Garage Atlas",
      settlementReference: "CHQ 445566",
      settlementDate: addDays(today(), -1),
      recourseCents: 20_000,
      notes: "Expertise faite",
      status: "processing",
    };
    const early = await t.call("PATCH", `/api/claims/${claim.id}`, { token: manager, body });
    expect(early.status).toBe(400);
    expect(early.body.fields?.settlementDate).toBe("settlement_before_declaration");
    const saved = await t.call("PATCH", `/api/claims/${claim.id}`, { token: manager, body: { ...body, settlementDate: today() } });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ beneficiary: "Garage Atlas", settlementReference: "CHQ 445566", settlementDate: today(), recourseCents: 20_000 });

    const r = (await report("claims_register")).body as ReportDto;
    expect(r.rows.find((x) => x.policyNumber === policy.policyNumber)).toMatchObject({
      opDate: today(),
      insurerReference: "SIN-778",
      insuranceCategory: "Assurance automobile",
      beneficiary: "Garage Atlas",
      settlementReference: "CHQ 445566",
      settlementAmount: 80_000,
      settlementDate: today(),
      recourse: 20_000,
      remarks: "Expertise faite",
    });
    expect(r.totals.settlementAmount).toBeGreaterThanOrEqual(80_000);
    expect(r.totals.recourse).toBeGreaterThanOrEqual(20_000);
    const french = (await report("claims_register", { language: "fr" })).body as ReportDto;
    expect(french.title).toBe("Registre des sinistres, règlements et recours");
    expect(french.columns.map((c) => c.label)).toContain(fr.reports.columns.recourse);
  });
});

describe("who may open the registers", () => {
  it("the production register needs the safe and bank; the claims register the claims", async () => {
    const id = await createEmployee(t, manager, "registres");
    const user = (await t.call("GET", `/api/users/${id}`, { token: manager })).body;
    const res = await t.call("PUT", `/api/users/${id}/permissions`, { token: manager, body: { version: user.version, permissions: ["reports.view", "policies.view", "claims.view"] } });
    expect(res.status).toBe(200);
    const token = (await t.login("registres", "secret1")).accessToken;
    const index = (await t.call("GET", "/api/reports", { token })).body as ReportsIndexDto;
    expect(index.reports.map((r) => r.code)).toContain("claims_register");
    expect(index.reports.map((r) => r.code)).not.toContain("production_register");
    expect((await report("production_register", {}, token)).status).toBe(403);
    expect((await report("claims_register", {}, token)).status).toBe(200);
    // Only the manager sets a rate.
    const type = (await catalog(t, manager)).types.find((x) => x.id === s.autoType);
    expect((await t.call("PATCH", `/api/insurance/types/${s.autoType}`, { token, body: { version: type?.version, name: type?.name, commissionRateBp: 900 } })).status).toBe(403);
  });
});
