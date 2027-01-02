/**
 * Phase 6A on a real PostgreSQL: dashboard numbers and cards by permission, the 18 reports
 * (columns, totals, permissions, safe and bank), Excel files with translated headers.
 */
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, businessDay } from "@alyassir/domain";
import {
  REPORT_CODES,
  type AgencySettingsDto,
  type DashboardDto,
  type ExcelFileDto,
  type ListItemDto,
  type PolicyDto,
  type PolicyFinanceDto,
  type ReceiptDto,
  type RemittanceCandidateDto,
  type ReportDto,
  type ReportsIndexDto,
} from "@alyassir/shared";
import { ReportsService } from "../src/reports/reports.service";
import { MANAGER, createEmployee, startApp, type TestApp } from "./harness";
import { cert, createClient, createVehicle, mustCreatePolicy, receiveDrawer, setPeriod, setupCatalog, type Setup } from "./fixtures";
import ar from "../../../packages/i18n/src/ar.json";
import fr from "../../../packages/i18n/src/fr.json";

let t: TestApp;
let manager: string;
let s: Setup;

async function employee(name: string, permissions: string[], supervisor = false): Promise<string> {
  const id = await createEmployee(t, manager, name);
  let user = (await t.call("GET", `/api/users/${id}`, { token: manager })).body;
  if (supervisor) user = (await t.call("PATCH", `/api/users/${id}`, { token: manager, body: { version: user.version, isSupervisor: true } })).body;
  const res = await t.call("PUT", `/api/users/${id}/permissions`, { token: manager, body: { version: user.version, permissions } });
  if (res.status !== 200) throw new Error(`permissions: ${res.status} ${JSON.stringify(res.body)}`);
  return (await t.login(name, "secret1")).accessToken;
}

const cashPolicy = async (amountCents: number, paidCents = amountCents) => {
  const client = await createClient(t, manager);
  const vehicle = await createVehicle(t, manager, client);
  return mustCreatePolicy(t, manager, s, client, [vehicle], {
    totalAmountCents: amountCents,
    ...(paidCents > 0 ? { finance: { payments: [{ method: "cash", amountCents: paidCents }] } } : {}),
  });
};
const dashboard = async (token = manager, period = "month"): Promise<DashboardDto> => (await t.call("GET", `/api/dashboard?period=${period}`, { token })).body;
const report = (code: string, body: Record<string, unknown> = {}, token = manager) => t.call("POST", `/api/reports/${code}`, { token, body: { language: "ar", ...body } });
/** The row of a sheet holding this value: the agency's header comes first (10/12/2026). */
const rowWith = (sheet: ExcelJS.Worksheet | undefined, value: unknown): number => {
  for (let i = 1; i <= (sheet?.rowCount ?? 0); i++) if ((sheet?.getRow(i).values as unknown[]).includes(value)) return i;
  return -1;
};
/** A text of the interface with its {{values}}. */
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(values[k]));

beforeAll(async () => {
  t = await startApp();
  manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
  s = await setupCatalog(t, manager);
  expect((await receiveDrawer(t, manager)).status).toBe(200);
  // Three cash payments: 1 000 + 500 + 250 MAD; one policy of 2 000 MAD not paid at all (a debt).
  await cashPolicy(100_000);
  await cashPolicy(50_000);
  await cashPolicy(25_000);
  await cashPolicy(200_000, 0);
  // One expense of 300 MAD, approved from the drawer.
  const cats = (await t.call("GET", "/api/expenses/categories", { token: manager })).body as ListItemDto[];
  const e = await t.call("POST", "/api/expenses", { token: manager, body: { idempotencyKey: randomUUID(), categoryId: cats[0]?.id, amountCents: 30_000, note: "Papier" } });
  expect(e.status).toBe(201);
  if (e.body.status === "pending") expect((await t.call("POST", `/api/expenses/${e.body.id}/approve`, { token: manager, body: { version: e.body.version } })).status).toBe(200);
});
afterAll(async () => t.close());

describe("dashboard (SPEC 19)", () => {
  it("adds up the payments, the debts, the expenses and the balances on the server", async () => {
    const d = await dashboard();
    expect(d.money).toMatchObject({ paymentsCents: 175_000, paymentsCount: 3, remainingCents: 200_000, expensesCents: 30_000, inCollectionCents: 0 });
    expect(d.balances).toEqual({ drawer: 145_000, safe: 0, bank: 0 });
    expect(d.clients).toBe(4);
    expect(d.policies).toMatchObject({ active: 4, expired: 0 });
    expect(d.charts.paymentsByDay?.reduce((n, x) => n + x.cents, 0)).toBe(175_000);
    expect(d.charts.policiesByMonth).toHaveLength(12);
    expect(d.charts.policiesByMonth?.at(-1)?.newIssues).toBe(4);
    expect(d.activity?.some((a) => a.actions > 0)).toBe(true);
  });

  it("shows each card only to who may see it", async () => {
    const plain = await employee("viewer", ["clients.view"]);
    const d = await dashboard(plain);
    expect(d.clients).toBe(4);
    expect(d.policies).toBeNull();
    expect(d.money).toBeNull();
    expect(d.balances).toBeNull();
    expect(d.openClaims).toBeNull();
    expect(d.activity).toBeNull();
    expect(d.charts).toEqual({ paymentsByDay: null, policiesByMonth: null });

    const cashier = await employee("cashview", ["drawer_balance.view", "finance_dashboard.view"]);
    const c = await dashboard(cashier);
    expect(c.balances).toEqual({ drawer: 145_000, safe: null, bank: null });
    expect(c.money?.paymentsCents).toBe(175_000);
    expect(c.clients).toBeNull();
  });

  it("refuses an unknown period", async () => {
    expect((await t.call("GET", "/api/dashboard?period=week", { token: manager })).status).toBe(400);
  });
});

describe("reports (SPEC 19)", () => {
  it("the manager sees the 18 reports; each one answers with its columns and totals", async () => {
    const index = (await t.call("GET", "/api/reports", { token: manager })).body as ReportsIndexDto;
    expect(index.reports.map((r) => r.code)).toEqual([...REPORT_CODES]);
    expect(index.canExport).toBe(true);
    // The client's statement is one client's (10/12/2026).
    const anyClient = ((await t.call("GET", "/api/clients?pageSize=10", { token: manager })).body as { items: { id: string }[] }).items[0]?.id;
    for (const code of REPORT_CODES) {
      const res = await report(code, code === "client_statement" ? { clientId: anyClient } : {});
      expect(res.status, code).toBe(200);
      const r = res.body as ReportDto;
      expect(r.title, code).toBe((ar.reports.titles as Record<string, string>)[code]);
      expect(r.columns.length, code).toBeGreaterThan(2);
      for (const c of r.columns) expect(c.label, `${code}.${c.key}`).toBe((ar.reports.columns as Record<string, string>)[c.key]);
    }
  });

  it("payments: rows, words in the chosen language and the total", async () => {
    const r = (await report("payments")).body as ReportDto;
    expect(r.rows).toHaveLength(3);
    expect(r.totals.amount).toBe(175_000);
    expect(r.rows[0]?.method).toBe(ar.finance.methods.cash);
    const f = (await report("payments", { language: "fr", method: "cash" })).body as ReportDto;
    expect(f.rows[0]?.method).toBe(fr.finance.methods.cash);
    expect(f.columns.find((c) => c.key === "amount")?.label).toBe(fr.reports.columns.amount);
    expect(f.subtitle).toContain(fr.finance.methods.cash);
    expect(((await report("payments", { method: "cheque" })).body as ReportDto).rows).toHaveLength(0);
  });

  it("dues, accounts, movements and expenses add up", async () => {
    const dues = (await report("dues", { status: "open" })).body as ReportDto;
    expect(dues.totals.remaining).toBe(200_000);
    const accounts = (await report("accounts")).body as ReportDto;
    expect(accounts.rows.map((r) => r.account)).toEqual([ar.finance.accounts.drawer, ar.finance.accounts.safe, ar.finance.accounts.bank]);
    expect(accounts.rows[0]).toMatchObject({ moneyIn: 175_000, moneyOut: 30_000, closingBalance: 145_000, current: 145_000 });
    const moves = (await report("movements", { account: "drawer" })).body as ReportDto;
    expect(moves.totals).toEqual({ moneyIn: 175_000, moneyOut: 30_000 });
    expect(((await report("expenses", { status: "approved" })).body as ReportDto).totals.amount).toBe(30_000);
    expect(((await report("policies")).body as ReportDto).totals.amount).toBe(375_000);
  });

  it("the period filter, and a wrong period is refused", async () => {
    expect(((await report("payments", { from: "2020-01-01", to: "2020-12-31" })).body as ReportDto).rows).toHaveLength(0);
    expect((await report("payments", { from: "2026-10-10", to: "2026-10-01" })).body.code).toBe("VALIDATION");
    expect((await report("nothing")).status).toBe(404);
  });

  it("each report needs its module; safe and bank only for the manager and named supervisors", async () => {
    const none = await employee("noreports", ["payments.view"]);
    expect((await t.call("GET", "/api/reports", { token: none })).status).toBe(403);
    expect((await report("payments", {}, none)).status).toBe(403);

    const rep = await employee("reporter", ["reports.view", "payments.view", "expenses.view"]);
    const index = (await t.call("GET", "/api/reports", { token: rep })).body as ReportsIndexDto;
    expect(index.reports.map((r) => r.code)).toEqual(["payments", "dues", "expenses", "collections"]);
    expect(index.canExport).toBe(false);
    expect((await report("payments", {}, rep)).status).toBe(200);
    for (const code of ["clients", "accounts", "movements", "insurer_withdrawals", "insurer_remittance", "audit", "user_activity", "messages"]) {
      expect((await report(code, {}, rep)).status, code).toBe(403);
    }
    expect((await t.call("POST", "/api/reports/payments/excel", { token: rep, body: { language: "ar" } })).status).toBe(403);

    // Drawer balance only: the accounts report shows the drawer and never the safe or the bank.
    const drawer = await employee("drawerrep", ["reports.view", "drawer_balance.view"]);
    const acc = (await report("accounts", {}, drawer)).body as ReportDto;
    expect(acc.rows.map((r) => r.account)).toEqual([ar.finance.accounts.drawer]);
    const asked = (await report("movements", { account: "bank" }, drawer)).body as ReportDto;
    expect(asked.rows.every((r) => r.account === ar.finance.accounts.drawer)).toBe(true);
    expect((await report("insurer_withdrawals", {}, drawer)).status).toBe(403);
    expect((await report("insurer_remittance", {}, drawer)).status).toBe(403);

    const sup = await employee("suprep", ["reports.view", "sup.transfers"], true);
    expect((await report("insurer_withdrawals", {}, sup)).status).toBe(200);
    expect((await report("insurer_remittance", {}, sup)).status).toBe(200);
    expect(((await report("accounts", {}, sup)).body as ReportDto).rows).toHaveLength(3);
    expect((await report("audit", {}, sup)).status).toBe(403);
  });

  it("the messages report shows titles and people, never the text of the messages", async () => {
    const body = "Texte confidentiel 123";
    const users = (await t.call("GET", "/api/users", { token: manager })).body as { id: string; username: string }[];
    const to = users.find((u) => u.username === "viewer")?.id;
    expect((await t.call("POST", "/api/messages/threads", { token: manager, body: { subject: "Question", body, to: [to] } })).status).toBe(201);
    const r = (await report("messages")).body as ReportDto;
    const row = r.rows.find((x) => x.subject === "Question");
    expect(row?.recipients).toContain("VIEWER");
    expect(row?.messagesCount).toBe(1);
    expect(row?.kind).toBe(ar.reports.messageKinds.message);
    expect(JSON.stringify(r)).not.toContain(body);
  });
});

describe("Excel (SPEC 19)", () => {
  it("a real .xlsx with the headers in the chosen language and the total in dirhams", async () => {
    for (const [lang, texts] of [["ar", ar], ["fr", fr]] as const) {
      const res = await t.call("POST", "/api/reports/payments/excel", { token: manager, body: { language: lang } });
      expect(res.status).toBe(200);
      const file = res.body as ExcelFileDto;
      expect(file.fileName).toMatch(/^payments-\d{4}-\d{2}-\d{2}\.xlsx$/);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(Buffer.from(file.dataBase64, "base64") as unknown as ArrayBuffer);
      const sheet = book.worksheets[0];
      expect(rowWith(sheet, texts.reports.titles.payments)).toBeGreaterThan(1);
      const header = sheet?.getRow(rowWith(sheet, texts.reports.columns.amount)).values as unknown[];
      expect(header).toContain(texts.reports.columns.amount);
      expect(header).toContain(texts.reports.columns.client);
      const last = sheet?.getRow(sheet.rowCount).values as unknown[];
      expect(last).toContain(texts.reports.total);
      expect(last).toContain(1750);
      expect(sheet?.views[0]?.rightToLeft ?? false).toBe(lang === "ar");
    }
  });
});

describe("no trace of the safe or the bank in the reports (review 03/11/2026)", () => {
  it("the movements and expenses reports show the manager's moves without the other account", async () => {
    expect((await t.call("POST", "/api/accounts/transfers", { token: manager, body: { idempotencyKey: randomUUID(), from: "drawer", to: "bank", amountCents: 20_000, reference: "Dépôt AWB" } })).status).toBe(200);
    const cats = (await t.call("GET", "/api/expenses/categories", { token: manager })).body as ListItemDto[];
    const e = (await t.call("POST", "/api/expenses", { token: manager, body: { idempotencyKey: randomUUID(), categoryId: cats[0]?.id, amountCents: 5_000, note: "Frais" } })).body;
    if (e.status === "pending") expect((await t.call("POST", `/api/expenses/${e.id}/approve`, { token: manager, body: { version: e.version, account: "bank" } })).status).toBe(200);
    const viewer = await employee("novault", ["reports.view", "drawer_balance.view", "expenses.view"]);
    const moves = (await report("movements", { account: "drawer" }, viewer)).body as ReportDto;
    const kinds = moves.rows.map((r) => r.kind);
    expect(kinds).toContain(ar.cash.kinds.manager_out);
    expect(kinds).not.toContain(ar.cash.kinds.transfer_out);
    expect(moves.rows.some((r) => String(r.note ?? "").includes("AWB"))).toBe(false);
    expect(((await report("movements", { account: "drawer" })).body as ReportDto).rows.map((r) => r.kind)).toContain(ar.cash.kinds.transfer_out);
    expect(((await report("expenses", {}, viewer)).body as ReportDto).rows.some((r) => r.account === ar.finance.accounts.bank)).toBe(false);
    expect(((await report("expenses")).body as ReportDto).rows.some((r) => r.account === ar.finance.accounts.bank)).toBe(true);
  });
});

describe("the responsible and the payments to insurers in the reports (owner decisions 03/12/2026)", () => {
  it("dues: who answers for each debt, and a filter by them", async () => {
    const ahmed = await createClient(t, manager);
    const youssef = await createClient(t, manager);
    const p = await mustCreatePolicy(t, manager, s, youssef, [await createVehicle(t, manager, youssef)], { totalAmountCents: 300_000, responsibleClientId: ahmed });
    const index = (await t.call("GET", "/api/reports", { token: manager })).body as ReportsIndexDto;
    expect(index.responsibles.map((r) => r.id)).toEqual([ahmed]);
    const r = (await report("dues", { responsibleClientId: ahmed })).body as ReportDto;
    expect(r.rows.map((x) => x.policyNumber)).toEqual([p.policyNumber]);
    expect(r.rows[0]?.responsible).toBeTruthy();
    expect(r.totals.remaining).toBe(300_000);
    expect(r.subtitle).toContain(ar.reports.filters.responsible);
  });

  it("policies and payments to insurers: covered or not yet, with the payment's date, month and reference", async () => {
    const month = businessDay(new Date()).slice(0, 7);
    const before = (await report("insurer_remittance", { status: "uncovered" })).body as ReportDto;
    expect(before.rows.length).toBeGreaterThanOrEqual(5);
    expect(before.rows[0]?.remittance).toBe(ar.reports.remittanceStatus.uncovered);
    const list = (await t.call("GET", `/api/accounts/insurer-payments/candidates?insurerId=${s.rma}&month=${month}&earlier=true`, { token: manager })).body as RemittanceCandidateDto[];
    const two = list.slice(0, 2);
    const pay = await t.call("POST", "/api/accounts/insurer-payments", {
      token: manager,
      body: { idempotencyKey: randomUUID(), insurerId: s.rma, account: "drawer", amountCents: 10_000, reference: "VIR-REP", coversMonth: month, periodIds: two.map((c) => c.periodId) },
    });
    expect(pay.status).toBe(200);
    const covered = (await report("insurer_remittance", { status: "covered" })).body as ReportDto;
    expect(covered.rows.map((r) => r.policyNumber).sort()).toEqual(two.map((c) => c.policyNumber).sort());
    expect(covered.rows[0]).toMatchObject({ remittance: ar.reports.remittanceStatus.covered, month, reference: "VIR-REP" });
    expect(covered.totals.amount).toBe(two.reduce((n, c) => n + c.totalAmountCents, 0));
    expect(((await report("insurer_remittance", { status: "uncovered" })).body as ReportDto).rows).toHaveLength(before.rows.length - 2);
    expect(((await report("insurer_remittance", { insurerId: s.other })).body as ReportDto).rows).toHaveLength(0);
    const paid = (await report("insurer_withdrawals")).body as ReportDto;
    expect(paid.rows.find((r) => r.reference === "VIR-REP")).toMatchObject({ month, periods: 2 });
  });
});

describe("the agency's header and the three reports of 10/12/2026", () => {
  const today = () => businessDay(new Date());
  const LOGO = "iVBORw0KGgoAAAANSUhEUgAAADwAAAAeCAIAAAD/+uoYAAAAPElEQVR42u3OQQ0AIAwEsPtjEUVzMnsowAI/sqRJBTRr1ziRlpaWln5yOl9IS0tLS0tLS0tLS0tLS49OX2QQ52GdaIEjAAAAAElFTkSuQmCC";
  const insured = async () => {
    const client = await createClient(t, manager);
    const vehicle = await createVehicle(t, manager, client);
    const policy = await mustCreatePolicy(t, manager, s, client, [vehicle], { totalAmountCents: 120_000 });
    return { client, vehicle, policy };
  };
  const receiptOf = async (policyId: string): Promise<ReceiptDto> => {
    const f = (await t.call("GET", `/api/policies/${policyId}/finance`, { token: manager })).body as PolicyFinanceDto;
    return (await t.call("GET", `/api/receipts/${f.receipts[0]?.id}`, { token: manager })).body as ReceiptDto;
  };

  it("receipts: the new ones carry the e-mail and the ICE; the earlier ones stay as they were printed", async () => {
    const before = await cashPolicy(40_000);
    const current = (await t.call("GET", "/api/settings/agency", { token: manager })).body as AgencySettingsDto;
    const saved = await t.call("PUT", "/api/settings/agency", {
      token: manager,
      body: {
        version: current.version,
        nameAr: current.nameAr,
        nameFr: "Agence Test",
        address: "12 bd Zerktouni, Casablanca",
        phone: "0522112233",
        email: "contact@agence-test.ma",
        licenseNumber: "AG-15",
        ice: "001 234 567 000 089",
        idleTimeoutMinutes: current.idleTimeoutMinutes,
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ email: "contact@agence-test.ma", ice: "001234567000089" });
    const logo = await t.call("PUT", "/api/settings/agency/logo", { token: manager, body: { version: saved.body.version, dataBase64: LOGO } });
    expect(logo.body.hasLogo).toBe(true);
    const after = await cashPolicy(40_000);
    // The receipt issued before keeps the header it was printed with (receipts from before 10/12/2026 have neither key).
    expect((await receiptOf(before.id)).snapshot.agency).toMatchObject({ email: "", ice: "" });
    expect((await receiptOf(after.id)).snapshot.agency).toMatchObject({ email: "contact@agence-test.ma", ice: "001234567000089", licenseNumber: "AG-15", hasLogo: true });
  });

  it("Excel: the agency's header and its logo come before the title", async () => {
    const res = await t.call("POST", "/api/reports/payments/excel", { token: manager, body: { language: "fr" } });
    expect(res.status).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from((res.body as ExcelFileDto).dataBase64, "base64") as unknown as ArrayBuffer);
    const sheet = book.worksheets[0];
    expect(sheet?.getCell(1, 1).value).toBe("Agence Test");
    expect(sheet?.getCell(2, 1).value).toBe("12 bd Zerktouni, Casablanca");
    expect(sheet?.getCell(3, 1).value).toBe("0522112233 · contact@agence-test.ma");
    expect(sheet?.getCell(4, 1).value).toBe(`${fill(fr.receipt.license, { number: "AG-15" })} · ${fill(fr.receipt.ice, { number: "001234567000089" })}`);
    expect(sheet?.getImages()).toHaveLength(1);
    expect(rowWith(sheet, fr.reports.titles.payments)).toBe(6);
    expect(rowWith(sheet, fr.reports.columns.amount)).toBeGreaterThan(6);
  });

  it("renewals: renewed (or changed), ended without renewal, not ended yet; annulled left out; the rate", async () => {
    const expiring = async (endOffset: number) => {
      const x = await insured();
      const end = addDays(today(), endOffset);
      await setPeriod(t, x.policy.id, addDays(end, -364), end, 24 * 400);
      return x;
    };
    const renewed = await expiring(4);
    const renewal = await t.call("POST", `/api/policies/${renewed.policy.id}/renew`, {
      token: manager,
      body: { idempotencyKey: randomUUID(), coverageDurationId: s.months12, totalAmountCents: 130_000, certificates: [{ vehicleId: renewed.vehicle, certificateNumber: cert() }] },
    });
    expect(renewal.status).toBe(200);
    const changed = await expiring(-3);
    const change = await t.call("POST", `/api/policies/${changed.policy.id}/change`, {
      token: manager,
      body: { idempotencyKey: randomUUID(), insuranceTypeId: s.autoType, policyNumber: `${changed.policy.policyNumber}-N`, coverageDurationId: s.months12, totalAmountCents: 140_000, certificates: [{ vehicleId: changed.vehicle, certificateNumber: cert() }] },
    });
    expect(change.status).toBe(200);
    const lost = await expiring(-2);
    const coming = await expiring(5);
    const annulled = await insured();
    await setPeriod(t, annulled.policy.id, addDays(today(), -10), addDays(today(), 3), 24 * 10);
    const annul = await t.call("POST", `/api/policies/${annulled.policy.id}/annul`, { token: manager, body: { idempotencyKey: randomUUID(), reason: "طلب العميل" } });
    expect(annul.body.validity).toBe("annulled");

    const days = { from: addDays(today(), -6), to: addDays(today(), 6) };
    const r = (await report("renewals", days)).body as ReportDto;
    const status = (p: PolicyDto) => r.rows.find((x) => x.policyNumber === p.policyNumber)?.renewal;
    expect(status(renewed.policy)).toBe(ar.reports.renewalStatus.renewed);
    expect(status(changed.policy)).toBe(ar.reports.renewalStatus.renewed);
    expect(status(lost.policy)).toBe(ar.reports.renewalStatus.not_renewed);
    expect(status(coming.policy)).toBe(ar.reports.renewalStatus.upcoming);
    expect(status(annulled.policy)).toBeUndefined();
    // The new period and the new policy end in a year: not in these days.
    expect(r.rows.filter((x) => x.policyNumber === renewed.policy.policyNumber)).toHaveLength(1);
    expect(r.rows.find((x) => x.policyNumber === `${changed.policy.policyNumber}-N`)).toBeUndefined();
    expect(r.rows.find((x) => x.policyNumber === lost.policy.policyNumber)?.phone).toBeTruthy();
    const n = (w: string) => r.rows.filter((x) => x.renewal === w).length;
    const yes = n(ar.reports.renewalStatus.renewed);
    const decided = yes + n(ar.reports.renewalStatus.not_renewed);
    expect(r.summary).toBe(fill(ar.reports.renewalRate, { rate: Math.round((yes * 100) / decided), renewed: yes, decided, upcoming: n(ar.reports.renewalStatus.upcoming) }));
    // One status chosen: its rows only, and no rate.
    const only = (await report("renewals", { ...days, status: "not_renewed" })).body as ReportDto;
    expect(only.rows.length).toBeGreaterThan(0);
    expect(only.rows.every((x) => x.renewal === ar.reports.renewalStatus.not_renewed)).toBe(true);
    expect(only.summary).toBeNull();
  });

  it("production summary: by insurer and type, the same totals as the policies report, no commission", async () => {
    const sum = (await report("production_summary")).body as ReportDto;
    const policies = (await report("policies")).body as ReportDto;
    expect(sum.rows.length).toBeGreaterThan(0);
    expect(sum.totals.amount).toBe(policies.totals.amount);
    expect(sum.totals.periods).toBe(policies.rows.length);
    expect((sum.totals.newIssues ?? 0) + (sum.totals.renewals ?? 0) + (sum.totals.changes ?? 0)).toBe(sum.totals.periods);
    const stopped = policies.rows.filter((x) => x.validity === ar.policies.validities.annulled || x.validity === ar.policies.validities.cancelled).length;
    expect(sum.totals.stopped).toBe(stopped);
    expect(sum.columns.map((c) => c.key)).not.toContain("commission");
  });

  it("a report longer than the screen: its first rows, but the totals, the rate and the number of all the rows (01/01/2027)", async () => {
    const service = t.app.get(ReportsService);
    const days = { from: addDays(today(), -400), to: addDays(today(), 400) };
    const anyClient = ((await t.call("GET", "/api/clients?pageSize=10", { token: manager })).body as { items: { id: string }[] }).items[0]?.id;
    let cut = 0;
    for (const code of REPORT_CODES) {
      const body = code === "client_statement" ? { clientId: anyClient } : days;
      service.maxRows = 10_000;
      const whole = (await report(code, body)).body as ReportDto;
      expect(whole.truncated, code).toBe(false);
      expect(whole.rowCount, code).toBe(whole.rows.length);
      service.maxRows = 1;
      try {
        const res = await report(code, body);
        expect(res.status, `${code} ${JSON.stringify(res.body).slice(0, 300)}`).toBe(200);
        const r = res.body as ReportDto;
        // The access log grows with the questions themselves.
        if (whole.rowCount > 1) {
          cut++;
          expect(r.truncated, code).toBe(true);
          expect(r.rows, code).toHaveLength(1);
          expect(r.rowCount, code).toBeGreaterThanOrEqual(whole.rowCount);
          expect(r.totals, code).toEqual(whole.totals);
          expect(r.summary, code).toBe(whole.summary);
        }
      } finally {
        service.maxRows = 10_000;
      }
    }
    expect(cut).toBeGreaterThan(8);
    // Written at the end of the Excel file too.
    service.maxRows = 2;
    try {
      const file = (await t.call("POST", "/api/reports/payments/excel", { token: manager, body: { language: "fr", ...days } })).body as ExcelFileDto;
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(Buffer.from(file.dataBase64, "base64") as unknown as ArrayBuffer);
      const all = ((await report("payments", days)).body as ReportDto).rowCount;
      expect(rowWith(book.worksheets[0], fill(fr.reports.truncated, { max: 2, count: all }))).toBeGreaterThan(0);
    } finally {
      service.maxRows = 10_000;
    }
  });

  it("client statement: each period of one client's policies, due, paid, in collection and owed", async () => {
    const client = await createClient(t, manager);
    const paidPolicy = await mustCreatePolicy(t, manager, s, client, [await createVehicle(t, manager, client)], { totalAmountCents: 300_000, finance: { payments: [{ method: "cash", amountCents: 300_000 }] } });
    const vehicle = await createVehicle(t, manager, client);
    const unpaidPolicy = await mustCreatePolicy(t, manager, s, client, [vehicle], { totalAmountCents: 200_000 });
    const first = (await report("client_statement", { clientId: client })).body as ReportDto;
    expect(first.rows).toHaveLength(2);
    for (const p of [paidPolicy, unpaidPolicy]) {
      const f = (await t.call("GET", `/api/policies/${p.id}/finance`, { token: manager })).body as PolicyFinanceDto;
      expect(first.rows.find((x) => x.policyNumber === p.policyNumber)).toMatchObject({
        amount: f.totals.dueCents,
        paid: f.totals.paidCents,
        inCollection: f.totals.inCollectionCents,
        remaining: f.totals.remainingCents,
      });
    }
    // The unpaid one is renewed, then a cheque of 500 MAD: it settles the older period first, and shows there.
    const renewal = await t.call("POST", `/api/policies/${unpaidPolicy.id}/renew`, {
      token: manager,
      body: { idempotencyKey: randomUUID(), coverageDurationId: s.months12, totalAmountCents: 100_000, certificates: [{ vehicleId: vehicle, certificateNumber: cert() }] },
    });
    expect(renewal.status).toBe(200);
    const cheque = await t.call("POST", `/api/policies/${unpaidPolicy.id}/payments`, {
      token: manager,
      body: { idempotencyKey: randomUUID(), method: "cheque", amountCents: 50_000, cheque: { number: "770011", bank: "CIH", drawerName: "Client", dueDate: addDays(today(), 5) } },
    });
    expect(cheque.status, JSON.stringify(cheque.body)).toBeLessThan(300);
    const r = (await report("client_statement", { clientId: client })).body as ReportDto;
    const periods = r.rows.filter((x) => x.policyNumber === unpaidPolicy.policyNumber);
    expect(periods).toHaveLength(2);
    expect(periods[0]).toMatchObject({ amount: 200_000, paid: 0, inCollection: 50_000, remaining: 150_000 });
    expect(periods[1]).toMatchObject({ amount: 100_000, paid: 0, inCollection: 0, remaining: 100_000 });
    expect(r.totals).toMatchObject({ amount: 600_000, paid: 300_000, inCollection: 50_000, remaining: 250_000 });
    expect(r.subtitle).toContain(ar.reports.filters.client);
    // No client, nothing to show.
    const none = await report("client_statement");
    expect(none.status).toBe(400);
    expect(none.body.fields.clientId).toBe("required");
    // Without "payments: view", no statement.
    const token = await employee("statement-reader", ["reports.view", "clients.view", "policies.view"]);
    const index = (await t.call("GET", "/api/reports", { token })).body as ReportsIndexDto;
    expect(index.reports.map((x) => x.code)).not.toContain("client_statement");
    expect((await report("client_statement", { clientId: client }, token)).status).toBe(403);
  });
});
