/**
 * The manager's corrections on a real PostgreSQL (owner decision 05/12/2026): any record, with a
 * reason; money corrected on its own dates (the wrong movement reversed on its date, the right one
 * written on its date, both marked "correction", nothing deleted); manager only; after going live a
 * closed day touched by a correction needs review.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessDay } from "@alyassir/domain";
import {
  ALL_PERMISSIONS,
  HEADER_AS_OF,
  type AccountDto,
  type DayDto,
  type ExpenseDto,
  type ListItemDto,
  type MoneyRecordDto,
  type MovementDto,
  type PaymentDto,
  type PolicyDto,
  type PolicyFinanceDto,
} from "@alyassir/shared";
import { MANAGER, createEmployee, ownerQuery, startApp, type TestApp } from "./harness";
import { catalog, cert, createClient, createVehicle, mustCreatePolicy, next, receiveDrawer, setupCatalog, type Setup } from "./fixtures";

let t: TestApp;
let manager: string;
let s: Setup;
let wafaAuto: string;
const at = (day: string) => ({ [HEADER_AS_OF]: day });
const REASON = "Erreur de saisie";

const policyBody = (client: string, vehicle: string, over: Record<string, unknown> = {}) => ({
  idempotencyKey: randomUUID(),
  clientId: client,
  insuranceTypeId: s.autoType,
  policyNumber: `CORR-${next()}`,
  coverageDurationId: s.months1,
  totalAmountCents: 200_000,
  isFleet: false,
  vehicles: [{ vehicleId: vehicle, certificateNumber: cert() }],
  ...over,
});

/** A client, a vehicle and a policy entered on `day` (historical entry). */
async function insured(day: string, over: Record<string, unknown> = {}, client?: string) {
  const owner = client ?? (await createClient(t, manager));
  const vehicle = await createVehicle(t, manager, owner);
  const res = await t.call("POST", "/api/policies", { token: manager, headers: at(day), body: policyBody(owner, vehicle, over) });
  if (res.status !== 201) throw new Error(`policy: ${res.status} ${JSON.stringify(res.body)}`);
  return { client: owner, vehicle, policy: res.body as PolicyDto };
}

const finance = async (policyId: string): Promise<PolicyFinanceDto> => (await t.call("GET", `/api/policies/${policyId}/finance`, { token: manager })).body;
const policyOf = async (policyId: string): Promise<PolicyDto> => (await t.call("GET", `/api/policies/${policyId}`, { token: manager })).body;
const balances = async (): Promise<Record<string, number>> =>
  Object.fromEntries(((await t.call("GET", "/api/accounts", { token: manager })).body as AccountDto[]).map((a) => [a.code, a.balanceCents]));
/** What an account held at the end of a day: the balance of each day must be right too. */
async function heldOn(account: string, day: string): Promise<number> {
  const res = await ownerQuery(t.db, "SELECT COALESCE(sum(amount_cents), 0)::text AS s FROM financial_transactions WHERE account_code = $1 AND business_date <= $2::date", [account, day]);
  return Number(res.rows[0]?.s);
}
const correct = (path: string, body: Record<string, unknown>, token = manager) => t.call("POST", `/api/corrections/${path}`, { token, body: { reason: REASON, ...body } });
const periodBody = (p: PolicyDto, over: Record<string, unknown> = {}) => {
  const period = p.periods[0] as PolicyDto["periods"][number];
  return {
    version: p.version,
    periodId: period.id,
    clientId: p.clientId,
    insuranceTypeId: p.insuranceTypeId,
    policyNumber: p.policyNumber,
    startDate: period.startDate,
    endDate: period.endDate,
    coverageDurationId: s.months1,
    totalAmountCents: period.totalAmountCents,
    ...over,
  };
};

beforeAll(async () => {
  t = await startApp({ historical: true });
  manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
  s = await setupCatalog(t, manager);
  wafaAuto = (await catalog(t, manager)).types.find((x) => x.insurerId === s.other)?.id as string;
  expect((await t.call("POST", "/api/historical/answer", { token: manager, body: { hasOldPolicies: true } })).body.mode).toBe("open");
  await t.call("PUT", "/api/historical/opening", { token: manager, body: { drawerCents: 1_000_000, safeCents: 0, bankCents: 1_000_000 } });
});
afterAll(async () => t.close());

describe("policies: any period, any field", () => {
  it("the start date moves the certificates and the vehicles' entry; dates outside the agency are refused", async () => {
    const { policy } = await insured("2026-05-10");
    const res = await correct(`policies/${policy.id}`, periodBody(policy, { startDate: "2026-05-08", endDate: "2026-06-07" }));
    expect(res.status).toBe(200);
    expect(res.body.periods[0]).toMatchObject({ startDate: "2026-05-08", endDate: "2026-06-07" });
    const certs = await ownerQuery(t.db, "SELECT to_char(issued_on, 'YYYY-MM-DD') AS d FROM certificates WHERE policy_id = $1", [policy.id]);
    expect(certs.rows).toEqual([{ d: "2026-05-08" }]);
    const entry = await ownerQuery(t.db, "SELECT to_char(pv.from_date, 'YYYY-MM-DD') AS d FROM period_vehicles pv JOIN policy_periods pp ON pp.id = pv.period_id WHERE pp.policy_id = $1", [policy.id]);
    expect(entry.rows).toEqual([{ d: "2026-05-08" }]);
    const op = await ownerQuery(t.db, "SELECT to_char(op_date, 'YYYY-MM-DD') AS d FROM policy_operations WHERE policy_id = $1 AND operation_type = 'new_issue'", [policy.id]);
    expect(op.rows).toEqual([{ d: "2026-05-08" }]);
    const audit = await ownerQuery(t.db, "SELECT reason, before->>'startDate' AS b, after->>'startDate' AS a FROM audit_log WHERE action = 'correction.policy' AND entity_id = $1", [policy.id]);
    expect(audit.rows).toEqual([{ reason: REASON, b: "2026-05-10", a: "2026-05-08" }]);
    const again = await policyOf(policy.id);
    expect((await correct(`policies/${policy.id}`, periodBody(again, { startDate: "2026-04-30", endDate: "2026-05-29" }))).body.code).toBe("DATE_OUT_OF_RANGE");
  });

  it("a renewal may not start inside the period before it", async () => {
    const { policy, vehicle } = await insured("2026-05-01");
    const renewed = await t.call("POST", `/api/policies/${policy.id}/renew`, {
      token: manager,
      headers: at("2026-06-01"),
      body: { idempotencyKey: randomUUID(), coverageDurationId: s.months1, totalAmountCents: 200_000, certificates: [{ vehicleId: vehicle, certificateNumber: cert() }] },
    });
    expect(renewed.status).toBe(200);
    const p = renewed.body as PolicyDto;
    const second = p.periods[1] as PolicyDto["periods"][number];
    const res = await correct(`policies/${p.id}`, { ...periodBody(p), periodId: second.id, startDate: "2026-05-20", endDate: "2026-06-19", totalAmountCents: second.totalAmountCents });
    expect(res.body.code).toBe("PERIODS_OVERLAP");
  });

  it("another client: the policy moves with its vehicle, payments and receipts", async () => {
    const { policy, vehicle } = await insured("2026-05-04", { finance: { payments: [{ method: "cash", amountCents: 30_000 }] } });
    const other = await createClient(t, manager, { fullName: "Karim BENNANI" });
    const res = await correct(`policies/${policy.id}`, periodBody(policy, { clientId: other }));
    expect(res.status).toBe(200);
    expect(res.body.clientId).toBe(other);
    const file = (await t.call("GET", `/api/clients/${other}`, { token: manager })).body as { vehicles: { id: string }[]; policies: { id: string }[] };
    expect(file.vehicles.map((v) => v.id)).toContain(vehicle);
    expect(file.policies.map((p) => p.id)).toContain(policy.id);
    const pays = await ownerQuery(t.db, "SELECT DISTINCT client_id::text AS c FROM payments WHERE policy_id = $1", [policy.id]);
    expect(pays.rows).toEqual([{ c: other }]);
    const receipts = await ownerQuery(t.db, "SELECT snapshot->'client'->>'name' AS n FROM receipts WHERE policy_id = $1", [policy.id]);
    expect(receipts.rows).toEqual([{ n: "Karim BENNANI" }]);
  });

  it("refused when the vehicle is also on another policy of the old client", async () => {
    const first = await insured("2026-05-02");
    const later = await t.call("POST", "/api/policies", { token: manager, headers: at("2026-06-10"), body: policyBody(first.client, first.vehicle) });
    expect(later.status).toBe(201);
    const other = await createClient(t, manager);
    expect((await correct(`policies/${later.body.id}`, periodBody(later.body, { clientId: other }))).body.code).toBe("VEHICLE_SHARED");
  });

  it("another insurer: refused while a payment to the old one covers the policy, allowed once that payment is corrected", async () => {
    const { policy } = await insured("2026-05-12");
    const period = policy.periods[0]?.id as string;
    const paid = await t.call("POST", "/api/accounts/insurer-payments", {
      token: manager,
      headers: at("2026-05-31"),
      body: { idempotencyKey: randomUUID(), insurerId: s.rma, account: "bank", amountCents: 150_000, reference: "VIR-RMA-05", note: "", coversMonth: "2026-05", periodIds: [period] },
    });
    expect(paid.status).toBe(200);
    expect((await correct(`policies/${policy.id}`, periodBody(policy, { insuranceTypeId: wafaAuto }))).body.code).toBe("INSURER_PAYMENT_COVERS");

    // The payment to RMA was 1 600 MAD, on 02/06, and did not cover this policy.
    const id = String((await ownerQuery(t.db, "SELECT id FROM insurer_payments WHERE reference = 'VIR-RMA-05'")).rows[0]?.id);
    const record = (await t.call("GET", `/api/corrections/money/insurer_payment/${id}`, { token: manager })).body as MoneyRecordDto;
    expect(record).toMatchObject({ amountCents: 150_000, businessDate: "2026-05-31", periodIds: [period], coversMonth: "2026-05" });
    expect(record.periods.map((p) => p.periodId)).toEqual([period]);
    const bank31 = await heldOn("bank", "2026-05-31");
    const fixed = await correct(`insurer-payments/${id}`, { insurerId: s.rma, account: "bank", amountCents: 160_000, businessDate: "2026-06-02", reference: "VIR-RMA-05", note: "", coversMonth: "2026-05", periodIds: [] });
    expect(fixed.status).toBe(200);
    expect(await heldOn("bank", "2026-05-31")).toBe(bank31 + 150_000);
    const rows = await ownerQuery(t.db, "SELECT to_char(business_date, 'YYYY-MM-DD') AS d, amount_cents::int AS a, correction_id IS NOT NULL AS c FROM financial_transactions WHERE insurer_payment_id IN (SELECT id FROM insurer_payments WHERE reference = 'VIR-RMA-05') ORDER BY id");
    expect(rows.rows).toEqual([
      { d: "2026-05-31", a: -150_000, c: false },
      { d: "2026-05-31", a: 150_000, c: true },
      { d: "2026-06-02", a: -160_000, c: true },
    ]);

    const now = await policyOf(policy.id);
    const moved = await correct(`policies/${policy.id}`, periodBody(now, { insuranceTypeId: wafaAuto }));
    expect(moved.status).toBe(200);
    expect(moved.body.insurerId).toBe(s.other);
    const certs = await ownerQuery(t.db, "SELECT insurer_id::text AS i FROM certificates WHERE policy_id = $1", [policy.id]);
    expect(certs.rows).toEqual([{ i: s.other }]);
  });

  it("unpaid instalments: new dates and amounts, the same total", async () => {
    const custom = [
      { dueDate: "2026-05-24", baseCents: 120_000, feeCents: 1_700 },
      { dueDate: "2026-06-24", baseCents: 120_000, feeCents: 0 },
    ];
    const { policy } = await insured("2026-05-24", { coverageDurationId: s.months12, totalAmountCents: 240_000, finance: { instalments: { count: 2, custom }, payments: [] } });
    const f = await finance(policy.id);
    const [a, b] = f.instalments;
    if (!a || !b) throw new Error("instalments");
    const wrong = await correct("instalments", { periodId: f.periodId, instalments: [{ id: a.id, dueDate: a.dueDate, amountCents: a.amountCents + 10_000 }, { id: b.id, dueDate: b.dueDate, amountCents: b.amountCents }] });
    expect(wrong.body).toMatchObject({ code: "INSTALMENT_TOTAL_MISMATCH", differenceCents: 10_000 });
    const ok = await correct("instalments", { periodId: f.periodId, instalments: [{ id: a.id, dueDate: a.dueDate, amountCents: a.amountCents + 20_000 }, { id: b.id, dueDate: "2026-07-10", amountCents: b.amountCents - 20_000 }] });
    expect(ok.status).toBe(200);
    expect(ok.body.instalments.map((x: { dueDate: string; amountCents: number }) => [x.dueDate, x.amountCents])).toEqual([
      ["2026-05-24", 141_700],
      ["2026-07-10", 100_000],
    ]);
  });
});

describe("payments: corrected or deleted on their own dates", () => {
  it("cash 500 on 15/05 was really 300 on 17/05: the drawer, each day, what is owed and the receipts follow", async () => {
    const { policy } = await insured("2026-05-15", { finance: { payments: [{ method: "cash", amountCents: 50_000 }] } });
    const before = await finance(policy.id);
    const wrong = before.payments[0] as PaymentDto;
    const drawer = (await balances()).drawer ?? 0;
    const on15 = await heldOn("drawer", "2026-05-15");
    const on17 = await heldOn("drawer", "2026-05-17");

    const res = await correct(`payments/${wrong.id}`, { version: wrong.version, method: "cash", amountCents: 30_000, receivedOn: "2026-05-17" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ amountCents: 30_000, receivedOn: "2026-05-17", status: "collected", corrected: true });

    expect((await balances()).drawer).toBe(drawer - 20_000);
    expect(await heldOn("drawer", "2026-05-15")).toBe(on15 - 50_000);
    expect(await heldOn("drawer", "2026-05-17")).toBe(on17 - 20_000);
    const after = await finance(policy.id);
    expect(after.totals.remainingCents).toBe(before.totals.remainingCents + 20_000);
    expect(after.payments.find((p) => p.id === wrong.id)).toMatchObject({ status: "cancelled", corrected: true });
    expect(after.receipts.map((r) => r.status).sort()).toEqual(["cancelled", "valid"]);

    // Nothing deleted: the wrong movement stays, with the one that reverses it on its own date.
    const rows = await ownerQuery(t.db, "SELECT kind, to_char(business_date, 'YYYY-MM-DD') AS d, amount_cents::int AS a FROM financial_transactions WHERE payment_id = $1 ORDER BY id", [wrong.id]);
    expect(rows.rows).toEqual([
      { kind: "payment_cash", d: "2026-05-15", a: 50_000 },
      { kind: "payment_reversed", d: "2026-05-15", a: -50_000 },
    ]);
    const moves = (await t.call("GET", "/api/accounts/movements?account=drawer&from=2026-05-15&to=2026-05-17", { token: manager })).body.items as MovementDto[];
    expect(moves.filter((m) => m.correction).map((m) => [m.businessDate, m.amountCents]).sort()).toEqual([
      ["2026-05-15", -50_000],
      ["2026-05-17", 30_000],
    ]);
  });

  it("cash that was really a cheque, confirmed on 26/05; then deleted: the bank gives it back on 26/05", async () => {
    const { policy } = await insured("2026-05-18", { totalAmountCents: 100_000, finance: { payments: [{ method: "cash", amountCents: 40_000 }] } });
    const wrong = (await finance(policy.id)).payments[0] as PaymentDto;
    const start = await balances();
    const cheque = { number: "7654321", bank: "CIH", drawerName: "Ali BENALI", dueDate: "2026-05-25" };
    const res = await correct(`payments/${wrong.id}`, { version: wrong.version, method: "cheque", amountCents: 40_000, receivedOn: "2026-05-18", cheque, confirmedOn: "2026-05-26" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ method: "cheque", status: "confirmed" });
    const mid = await balances();
    expect(mid.drawer).toBe((start.drawer ?? 0) - 40_000);
    expect(mid.bank).toBe((start.bank ?? 0) + 40_000);
    const bankRows = await ownerQuery(t.db, "SELECT kind, to_char(business_date, 'YYYY-MM-DD') AS d FROM financial_transactions WHERE payment_id = $1", [res.body.id]);
    expect(bankRows.rows).toEqual([{ kind: "payment_confirmed", d: "2026-05-26" }]);

    const confirmed = res.body as PaymentDto;
    const gone = await correct(`payments/${confirmed.id}/delete`, { version: confirmed.version });
    expect(gone.status).toBe(200);
    expect(gone.body.status).toBe("cancelled");
    expect((await balances()).bank).toBe(start.bank);
    const back = await ownerQuery(t.db, "SELECT to_char(business_date, 'YYYY-MM-DD') AS d, amount_cents::int AS a FROM financial_transactions WHERE payment_id = $1 AND kind = 'payment_reversed'", [confirmed.id]);
    expect(back.rows).toEqual([{ d: "2026-05-26", a: -40_000 }]);
    expect((await finance(policy.id)).totals.remainingCents).toBe(100_000);
  });
});

describe("expenses and accounts", () => {
  it("an approved expense corrected (amount, day, account), then deleted", async () => {
    const cats = (await t.call("GET", "/api/expenses/categories", { token: manager })).body as ListItemDto[];
    const created = await t.call("POST", "/api/expenses", { token: manager, headers: at("2026-05-20"), body: { idempotencyKey: randomUUID(), categoryId: cats[0]?.id, amountCents: 10_000, note: "Papier" } });
    expect(created.status).toBe(201);
    let e = created.body as ExpenseDto;
    if (e.status === "pending") e = (await t.call("POST", `/api/expenses/${e.id}/approve`, { token: manager, headers: at("2026-05-20"), body: { version: e.version, account: "drawer" } })).body;
    expect(e.status).toBe("approved");
    const start = await balances();
    const res = await correct(`expenses/${e.id}`, { version: e.version, categoryId: cats[1]?.id, amountCents: 12_000, expenseDate: "2026-05-21", account: "bank", note: "Papier et encre" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ amountCents: 12_000, expenseDate: "2026-05-21", account: "bank" });
    const mid = await balances();
    expect(mid.drawer).toBe((start.drawer ?? 0) + 10_000);
    expect(mid.bank).toBe((start.bank ?? 0) - 12_000);
    const gone = await correct(`expenses/${e.id}/delete`, { version: res.body.version });
    expect(gone.body.status).toBe("cancelled");
    expect((await balances()).bank).toBe(start.bank);
    const rows = await ownerQuery(t.db, "SELECT kind, account_code AS c, to_char(business_date, 'YYYY-MM-DD') AS d, amount_cents::int AS a FROM financial_transactions WHERE expense_id = $1 ORDER BY id", [e.id]);
    expect(rows.rows).toEqual([
      { kind: "expense", c: "drawer", d: "2026-05-20", a: -10_000 },
      { kind: "expense_reversed", c: "drawer", d: "2026-05-20", a: 10_000 },
      { kind: "expense", c: "bank", d: "2026-05-21", a: -12_000 },
      { kind: "expense_reversed", c: "bank", d: "2026-05-21", a: 12_000 },
    ]);
  });

  it("a transfer corrected: reversed on its day, recorded again on the right one; once only", async () => {
    const start = await balances();
    expect((await t.call("POST", "/api/accounts/transfers", { token: manager, headers: at("2026-05-22"), body: { idempotencyKey: randomUUID(), from: "drawer", to: "safe", amountCents: 20_000, reference: "" } })).status).toBe(200);
    const id = String((await ownerQuery(t.db, "SELECT id FROM transfers WHERE reverses_id IS NULL ORDER BY created_at DESC LIMIT 1")).rows[0]?.id);
    const record = (await t.call("GET", `/api/corrections/money/transfer/${id}`, { token: manager })).body as MoneyRecordDto;
    expect(record).toMatchObject({ from: "drawer", to: "safe", amountCents: 20_000, businessDate: "2026-05-22", reversed: false });
    const res = await correct(`transfers/${id}`, { from: "drawer", to: "bank", amountCents: 25_000, businessDate: "2026-05-23", reference: "Dépôt" });
    expect(res.status).toBe(200);
    const end = await balances();
    expect(end).toEqual({ drawer: (start.drawer ?? 0) - 25_000, safe: start.safe, bank: (start.bank ?? 0) + 25_000 });
    expect((await correct(`transfers/${id}`, { from: "drawer", to: "bank", amountCents: 25_000, businessDate: "2026-05-23", reference: "" })).body.code).toBe("ALREADY_REVERSED");
  });
});

describe("claims and vehicles", () => {
  it("a claim's accident and declaration dates", async () => {
    const { policy } = await insured("2026-05-05");
    const created = await t.call("POST", "/api/claims", { token: manager, headers: at("2026-05-20"), body: { policyId: policy.id, accidentDate: "2026-05-18", place: "Rabat", description: "Choc", requestedCents: 100_000 } });
    expect(created.status).toBe(201);
    const res = await correct(`claims/${created.body.id}`, { version: created.body.version, policyId: policy.id, accidentDate: "2026-05-10", declaredOn: "2026-05-12" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ accidentDate: "2026-05-10", declaredOn: "2026-05-12" });
    expect((await correct(`claims/${created.body.id}`, { version: res.body.version, policyId: policy.id, accidentDate: "2026-05-10", declaredOn: "2026-05-09" })).status).toBe(400);
  });

  it("a vehicle under the wrong client moves; one on a policy moves with the policy instead", async () => {
    const a = await createClient(t, manager);
    const b = await createClient(t, manager);
    const free = await createVehicle(t, manager, a);
    const v = (await t.call("GET", `/api/vehicles/${free}`, { token: manager })).body;
    const res = await correct(`vehicles/${free}/owner`, { version: v.version, clientId: b });
    expect(res.status).toBe(200);
    expect(res.body.clientId).toBe(b);
    const { vehicle } = await insured("2026-05-06");
    const insuredVehicle = (await t.call("GET", `/api/vehicles/${vehicle}`, { token: manager })).body;
    expect((await correct(`vehicles/${vehicle}/owner`, { version: insuredVehicle.version, clientId: b })).body.code).toBe("VEHICLE_HAS_POLICIES");
  });
});

describe("after going live", () => {
  let live: TestApp;
  let boss: string;
  let ls: Setup;

  beforeAll(async () => {
    live = await startApp();
    boss = (await live.login(MANAGER.username, MANAGER.password)).accessToken;
    ls = await setupCatalog(live, boss);
  });
  afterAll(async () => live.close());

  async function cashPolicy(): Promise<PaymentDto> {
    const client = await createClient(live, boss);
    const vehicle = await createVehicle(live, boss, client);
    const p = await mustCreatePolicy(live, boss, ls, client, [vehicle], { totalAmountCents: 100_000, finance: { payments: [{ method: "cash", amountCents: 10_000 }] } });
    return ((await live.call("GET", `/api/policies/${p.id}/finance`, { token: boss })).body as PolicyFinanceDto).payments[0] as PaymentDto;
  }

  it("a supervisor with every power may not correct; only the manager", async () => {
    expect((await receiveDrawer(live, boss)).status).toBe(200);
    const payment = await cashPolicy();
    const id = await createEmployee(live, boss, "chief");
    let user = (await live.call("GET", `/api/users/${id}`, { token: boss })).body;
    user = (await live.call("PATCH", `/api/users/${id}`, { token: boss, body: { version: user.version, isSupervisor: true } })).body;
    await live.call("PUT", `/api/users/${id}/permissions`, { token: boss, body: { version: user.version, permissions: ALL_PERMISSIONS } });
    const chief = (await live.login("chief", "secret1")).accessToken;
    const body = { version: payment.version, method: "cash", amountCents: 8_000, receivedOn: payment.receivedOn, reason: REASON };
    expect((await live.call("POST", `/api/corrections/payments/${payment.id}`, { token: chief, body })).status).toBe(403);
    expect((await live.call("POST", `/api/corrections/payments/${payment.id}/delete`, { token: chief, body: { version: payment.version, reason: REASON } })).status).toBe(403);
  });

  it("a closed day touched by a correction needs review", async () => {
    const today = businessDay(new Date());
    const payment = await cashPolicy();
    const state = (await live.call("GET", "/api/drawer", { token: boss })).body as { balanceCents: number; expectedCashCents: number; session: { version: number } | null };
    const closed = await live.call("POST", "/api/drawer/close", { token: boss, body: { sessionVersion: state.session?.version ?? 1, countedCents: state.expectedCashCents, reason: "" } });
    expect(closed.status).toBe(200);
    const day = async (): Promise<DayDto | undefined> => ((await live.call("GET", "/api/drawer/days", { token: boss })).body as DayDto[]).find((d) => d.date === today);
    expect((await day())?.status).toBe("closed");
    const drawer = state.balanceCents;
    const res = await live.call("POST", `/api/corrections/payments/${payment.id}`, { token: boss, body: { version: payment.version, method: "cash", amountCents: 8_000, receivedOn: today, reason: REASON } });
    expect(res.status).toBe(200);
    expect((await day())?.status).toBe("needs_review");
    const accounts = (await live.call("GET", "/api/accounts", { token: boss })).body as AccountDto[];
    expect(accounts.find((a) => a.code === "drawer")?.balanceCents).toBe(drawer - 2_000);
  });
});
