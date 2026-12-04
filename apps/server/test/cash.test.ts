/**
 * Phase 4 on a real PostgreSQL: shared drawer session, receiving and closing, day status, expenses,
 * transfers, payments to insurers, bank withdrawals, reverse movements, who sees the safe and bank.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessDay } from "@alyassir/domain";
import type { AccountDto, DayDto, DrawerStateDto, ExpenseDto, ListItemDto, MovementDto, PolicyDto, PolicyRemittanceDto, RemittanceCandidateDto } from "@alyassir/shared";
import { MANAGER, createEmployee, ownerQuery, startApp, type TestApp } from "./harness";
import { appQuery, createClient, createVehicle, mustCreatePolicy, receiveDrawer, setPeriod, setupCatalog, type Setup } from "./fixtures";

let t: TestApp;
let manager: string;
let s: Setup;

beforeAll(async () => {
  t = await startApp();
  manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
  s = await setupCatalog(t, manager);
});
afterAll(async () => t.close());

async function employee(name: string, permissions: string[], supervisor = false): Promise<string> {
  const id = await createEmployee(t, manager, name);
  let user = (await t.call("GET", `/api/users/${id}`, { token: manager })).body;
  if (supervisor) user = (await t.call("PATCH", `/api/users/${id}`, { token: manager, body: { version: user.version, isSupervisor: true } })).body;
  await t.call("PUT", `/api/users/${id}/permissions`, { token: manager, body: { version: user.version, permissions } });
  return (await t.login(name, "secret1")).accessToken;
}

const state = async (token = manager): Promise<DrawerStateDto> => (await t.call("GET", "/api/drawer", { token })).body;
const balances = async (): Promise<Record<string, number>> =>
  Object.fromEntries(((await t.call("GET", "/api/accounts", { token: manager })).body as AccountDto[]).map((a) => [a.code, a.balanceCents]));
const close = async (token: string, countedCents: number, reason = "") => {
  const st = await state(token);
  return t.call("POST", "/api/drawer/close", { token, body: { sessionVersion: st.session?.version ?? 1, countedCents, reason } });
};
const cashPolicy = async (token: string, amountCents: number) => {
  const client = await createClient(t, manager);
  const vehicle = await createVehicle(t, manager, client);
  return mustCreatePolicy(t, token, s, client, [vehicle], { totalAmountCents: amountCents, finance: { payments: [{ method: "cash", amountCents }] } });
};
const pay = (policyId: string, amountCents: number, token = manager) =>
  t.call("POST", `/api/policies/${policyId}/payments`, { token, body: { idempotencyKey: randomUUID(), method: "cash", amountCents } });
const categories = async (): Promise<ListItemDto[]> => (await t.call("GET", "/api/expenses/categories", { token: manager })).body;
const addExpense = (token: string, amountCents: number, key = randomUUID()) =>
  categories().then((c) => t.call("POST", "/api/expenses", { token, body: { idempotencyKey: key, categoryId: c.find((x) => x.code === "cleaning")?.id, amountCents, note: "Produits" } }));
const transfer = (from: string, to: string, amountCents: number, token = manager, key = randomUUID()) =>
  t.call("POST", "/api/accounts/transfers", { token, body: { idempotencyKey: key, from, to, amountCents, reference: "" } });
/** Recipients of the latest automatic message of this kind, as "to:username" / "cc:username". */
async function recipientsOf(event: string): Promise<string[]> {
  const res = await ownerQuery(
    t.db,
    `SELECT r.kind || ':' || u.username AS who FROM message_recipients r JOIN users u ON u.id = r.user_id
     WHERE r.message_id = (SELECT m.id FROM messages m JOIN message_threads th ON th.id = m.thread_id WHERE th.subject = $1 ORDER BY m.created_at DESC LIMIT 1)
     ORDER BY 1`,
    [`system:${event}`],
  );
  return res.rows.map((r) => String(r.who));
}
async function systemMessages(event: string): Promise<{ body: string }[]> {
  const res = await ownerQuery(t.db, "SELECT m.body FROM messages m JOIN message_threads th ON th.id = m.thread_id WHERE th.subject = $1 ORDER BY m.created_at", [`system:${event}`]);
  return res.rows as { body: string }[];
}

describe("receiving the drawer (SPEC 17.3, owner decisions 28/10/2026)", () => {
  it("no cash before receiving it; cheques are still possible", async () => {
    const client = await createClient(t, manager);
    const vehicle = await createVehicle(t, manager, client);
    const policy = await mustCreatePolicy(t, manager, s, client, [vehicle], { totalAmountCents: 100_000 });
    expect((await pay(policy.id, 10_000)).body.code).toBe("DRAWER_NOT_RECEIVED");
    const cheque = await t.call("POST", `/api/policies/${policy.id}/payments`, {
      token: manager,
      body: { idempotencyKey: randomUUID(), method: "cheque", amountCents: 10_000, cheque: { number: "1", bank: "CIH", drawerName: "Said", dueDate: businessDay(new Date()) } },
    });
    expect(cheque.status).toBe(200);
    expect((await state()).session).toBeNull();
  });

  it("the first person opens the session; the next one joins it; a gap needs a reason", async () => {
    const a = await employee("cashier1", ["clients.view", "vehicles.view", "policies.view", "policies.create", "payments.view", "payments.create"]);
    const b = await employee("cashier2", ["payments.view", "payments.create", "closing.view", "closing.create"]);
    expect((await receiveDrawer(t, a)).status).toBe(200);
    let st = await state(a);
    expect(st.holder).toBe(true);
    expect(st.session?.members.map((m) => m.name)).toEqual(["CASHIER1"]);
    // A takes 3 000 MAD in cash; each movement keeps the name of who did it.
    expect((await cashPolicy(a, 300_000)).policyNumber).toBeTruthy();
    st = await state(a);
    expect(st.balanceCents).toBe(300_000);
    // B was shown an old balance: shown again.
    const stale = await t.call("POST", "/api/drawer/receive", { token: b, body: { shownCents: st.balanceCents + 1, countedCents: 0, reason: "" } });
    expect(stale.body.code).toBe("SESSION_CHANGED");
    // B finds 5 MAD less and says nothing: refused.
    expect((await receiveDrawer(t, b, st.balanceCents - 500)).body.code).toBe("DIFFERENCE_REASON_REQUIRED");
    expect((await receiveDrawer(t, b, st.balanceCents - 500, "Pièce manquante")).status).toBe(200);
    st = await state(b);
    expect(st.session?.members.map((m) => m.name)).toEqual(["CASHIER1", "CASHIER2"]);
    expect(st.session?.members[1]).toMatchObject({ differenceCents: -500, reason: "Pièce manquante" });
    // Owner decision 28/10/2026: the drawer now holds what B really found.
    expect(st.balanceCents).toBe(299_500);
    expect(JSON.parse((await systemMessages("drawer_receive_difference")).at(-1)?.body ?? "{}").params).toMatchObject({ employee: "CASHIER2", handedBy: "CASHIER1", differenceCents: -500 });
    // The question goes to the one already holding the drawer and to B, the manager in copy.
    expect(await recipientsOf("drawer_receive_difference")).toEqual(["cc:manager", "to:cashier1", "to:cashier2"]);
    // Receiving twice is harmless.
    expect((await receiveDrawer(t, b)).status).toBe(200);
    expect((await state(b)).session?.members).toHaveLength(2);
    expect((await state()).session?.byUser).toEqual([
      expect.objectContaining({ name: "CASHIER1", inCents: 300_000, outCents: 0 }),
      expect.objectContaining({ name: "CASHIER2", inCents: 0, outCents: 500 }),
    ]);
    const adjust = await ownerQuery(t.db, "SELECT amount_cents, note FROM financial_transactions WHERE kind = 'count_adjustment'");
    expect(adjust.rows).toEqual([{ amount_cents: "-500", note: "Pièce manquante" }]);
  });

  it("someone who never handles cash may not receive the drawer", async () => {
    const viewer = await employee("viewer", ["clients.view"]);
    expect((await t.call("GET", "/api/drawer", { token: viewer })).status).toBe(403);
    expect((await t.call("POST", "/api/drawer/receive", { token: viewer, body: { shownCents: 0, countedCents: 0, reason: "" } })).status).toBe(403);
  });
});

describe("closing = handover (SPEC 17.3)", () => {
  it("expected 3 500, counted 3 300: refused without a reason, then closed for everyone", async () => {
    const b = (await t.login("cashier2", "secret1")).accessToken;
    const st = await state(b);
    expect(st.balanceCents).toBe(299_500);
    // Bring the drawer to 3 500 MAD.
    const client = await createClient(t, manager);
    const vehicle = await createVehicle(t, manager, client);
    const policy = await mustCreatePolicy(t, manager, s, client, [vehicle], { totalAmountCents: 50_500 });
    await receiveDrawer(t, manager);
    expect((await pay(policy.id, 50_500)).status).toBe(200);
    expect((await state(b)).balanceCents).toBe(350_000);
    expect((await close(b, 330_000)).body.code).toBe("DIFFERENCE_REASON_REQUIRED");
    const closed = await close(b, 330_000, "Dépense de nettoyage en attente");
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ expectedCents: 350_000, countedCents: 330_000, differenceCents: -20_000, closedOnBehalf: false });
    expect(closed.body.members).toHaveLength(3);
    expect(closed.body.members.slice(0, 2).map((m: { name: string }) => m.name)).toEqual(["CASHIER1", "CASHIER2"]);
    // Owner decision 28/10/2026: after the count, the drawer holds what was really found.
    expect((await state(b)).balanceCents).toBe(330_000);
    expect((await state(b)).session).toBeNull();
    // Everyone has to receive the drawer again.
    const unpaid = await mustCreatePolicy(t, manager, s, await createClient(t, manager), [], { insuranceTypeId: s.homeType, totalAmountCents: 10_000 });
    expect((await pay(unpaid.id, 1_000)).body.code).toBe("DRAWER_NOT_RECEIVED");
    expect(JSON.parse((await systemMessages("drawer_close_difference")).at(-1)?.body ?? "{}").params).toMatchObject({ differenceCents: -20_000 });
  });

  it("a gap when receiving after a closing: the drawer is corrected, the closer and the receiver are asked", async () => {
    const a = (await t.login("cashier1", "secret1")).accessToken;
    expect((await receiveDrawer(t, a, 329_000)).body.code).toBe("DIFFERENCE_REASON_REQUIRED");
    expect((await receiveDrawer(t, a, 329_000, "10 MAD manquent")).status).toBe(200);
    expect((await state(a)).balanceCents).toBe(329_000);
    expect(JSON.parse((await systemMessages("drawer_receive_difference")).at(-1)?.body ?? "{}").params).toMatchObject({
      employee: "CASHIER1",
      handedBy: "CASHIER2",
      closedCountedCents: 330_000,
      shownCents: 330_000,
      countedCents: 329_000,
      differenceCents: -1_000,
    });
    expect(await recipientsOf("drawer_receive_difference")).toEqual(["cc:manager", "to:cashier1", "to:cashier2"]);
    // Both can answer in the same thread.
    const b = (await t.login("cashier2", "secret1")).accessToken;
    const threads = (await t.call("GET", "/api/messages/threads", { token: b })).body as { id: string; subject: string }[];
    const thread = threads.find((x) => x.subject === "system:drawer_receive_difference");
    expect((await t.call("POST", `/api/messages/threads/${thread?.id}/reply`, { token: b, body: { body: "J'ai rendu 10 MAD à un client" } })).status).toBeLessThan(300);
  });

  it("on behalf: only the manager or a supervisor with that power, always with a reason", async () => {
    const a = (await t.login("cashier1", "secret1")).accessToken;
    await receiveDrawer(t, a);
    const sup = await employee("chief", ["closing.view", "closing.create", "sup.close_session_on_behalf"], true);
    const other = await employee("other", ["closing.view", "closing.create"]);
    const balance = (await state(a)).balanceCents;
    expect((await close(other, balance, "Absent")).status).toBe(403);
    expect((await close(sup, balance)).body.code).toBe("REASON_REQUIRED");
    const res = await close(sup, balance, "Cashier1 est parti malade");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ closedOnBehalf: true, differenceCents: 0 });
    expect(JSON.parse((await systemMessages("drawer_closed_on_behalf")).at(-1)?.body ?? "{}").params).toMatchObject({ employee: "CHIEF" });
  });

  it("day status: closed, then needs review after a later movement, approved, reopened", async () => {
    const today = businessDay(new Date());
    const day = async (): Promise<DayDto | undefined> => ((await t.call("GET", "/api/drawer/days", { token: manager })).body as DayDto[]).find((d) => d.date === today);
    expect((await day())?.status).toBe("closed");
    expect((await day())?.closings).toBe(2);
    await receiveDrawer(t, manager);
    const p = await cashPolicy(manager, 10_000);
    expect(p.id).toBeTruthy();
    expect((await day())?.status).toBe("needs_review");
    const employeeToken = (await t.login("cashier2", "secret1")).accessToken;
    expect((await t.call("POST", "/api/drawer/days/review", { token: employeeToken, body: { date: today, action: "approve" } })).status).toBe(403);
    expect((await t.call("POST", "/api/drawer/days/review", { token: manager, body: { date: today, action: "approve" } })).status).toBe(200);
    expect((await day())?.status).toBe("closed");
    expect((await t.call("POST", "/api/drawer/days/review", { token: manager, body: { date: today, action: "reopen" } })).status).toBe(400);
    expect((await t.call("POST", "/api/drawer/days/review", { token: manager, body: { date: today, action: "reopen", reason: "Erreur de comptage" } })).status).toBe(200);
    expect((await day())?.status).toBe("open");
    expect((await close(manager, (await state()).balanceCents)).status).toBe(200);
    expect((await day())?.status).toBe("closed");
    const list = await t.call("GET", "/api/drawer/closings", { token: manager });
    expect(list.body.total).toBe(3);
  });

  it("two people closing at the same moment: one closing", async () => {
    await receiveDrawer(t, manager);
    const b = (await t.login("cashier2", "secret1")).accessToken;
    await receiveDrawer(t, b);
    const balance = (await state()).balanceCents;
    const [r1, r2] = await Promise.all([close(manager, balance), close(b, balance)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(["SESSION_NOT_OPEN", "SESSION_CHANGED"]).toContain((r1.status === 409 ? r1 : r2).body.code);
    expect((await state()).session).toBeNull();
  });
});

describe("expenses (SPEC 17.2)", () => {
  let cashier = "";
  beforeAll(async () => {
    cashier = await employee("spender", ["expenses.view", "expenses.create"]);
  });

  it("added by an employee who received the drawer; no effect until approved; the manager is told", async () => {
    expect((await addExpense(cashier, 20_000)).body.code).toBe("DRAWER_NOT_RECEIVED");
    await receiveDrawer(t, cashier);
    const before = (await balances()).drawer ?? 0;
    const key = randomUUID();
    const res = await addExpense(cashier, 20_000, key);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "pending", amountCents: 20_000, createdByName: "SPENDER" });
    // Same click twice: one expense.
    expect((await addExpense(cashier, 20_000, key)).body.id).toBe(res.body.id);
    expect((await balances()).drawer).toBe(before);
    expect((await state(cashier)).pendingExpensesCents).toBe(20_000);
    expect(JSON.parse((await systemMessages("expense_pending")).at(-1)?.body ?? "{}").params).toMatchObject({ employee: "SPENDER", amountCents: 20_000, category: "cleaning" });
    // The employee may not approve, edit or cancel.
    expect((await t.call("POST", `/api/expenses/${res.body.id}/approve`, { token: cashier, body: { version: 1 } })).status).toBe(403);
    expect((await t.call("PATCH", `/api/expenses/${res.body.id}`, { token: cashier, body: { version: 1, categoryId: res.body.category.id, amountCents: 1 } })).status).toBe(403);
  });

  it("approved: the drawer goes down; rejected: a shortage (owner decision 02/11/2026); cancelled: the money comes back", async () => {
    const list = (await t.call("GET", "/api/expenses?status=pending", { token: manager })).body.items as ExpenseDto[];
    const e = list[0] as ExpenseDto;
    const before = (await balances()).drawer ?? 0;
    // The manager first corrects the amount (pending only).
    const edited = await t.call("PATCH", `/api/expenses/${e.id}`, { token: manager, body: { version: e.version, categoryId: e.category.id, amountCents: 15_000, note: "Produits" } });
    expect(edited.body.amountCents).toBe(15_000);
    const ok = await t.call("POST", `/api/expenses/${e.id}/approve`, { token: manager, body: { version: edited.body.version } });
    expect(ok.body).toMatchObject({ status: "approved", account: "drawer" });
    expect((await balances()).drawer).toBe(before - 15_000);
    expect((await t.call("PATCH", `/api/expenses/${e.id}`, { token: manager, body: { version: ok.body.version, categoryId: e.category.id, amountCents: 1 } })).body.code).toBe("EXPENSE_NOT_PENDING");

    const second = (await addExpense(cashier, 9_000)).body as ExpenseDto;
    expect((await t.call("POST", `/api/expenses/${second.id}/reject`, { token: manager, body: { version: second.version } })).status).toBe(400);
    const rejected = await t.call("POST", `/api/expenses/${second.id}/reject`, { token: manager, body: { version: second.version, reason: "Pas de facture" } });
    expect(rejected.body).toMatchObject({ status: "rejected", rejectReason: "Pas de facture" });
    // Its 90 MAD had left the drawer: the balance goes down by them.
    expect((await balances()).drawer).toBe(before - 24_000);

    const cancelled = await t.call("POST", `/api/expenses/${e.id}/cancel`, { token: manager, body: { version: ok.body.version, reason: "Doublon" } });
    expect(cancelled.body.status).toBe("cancelled");
    expect((await balances()).drawer).toBe(before - 9_000);
  });

  it("a supervisor with 'approve expenses' may approve; the manager adds categories in Latin letters", async () => {
    const sup = await employee("approver", ["expenses.view", "sup.approve_expenses"], true);
    const e = (await addExpense(cashier, 1_000)).body as ExpenseDto;
    expect((await t.call("POST", `/api/expenses/${e.id}/approve`, { token: sup, body: { version: e.version } })).body.status).toBe("approved");
    expect((await t.call("POST", "/api/expenses/categories", { token: manager, body: { name: "صيانة" } })).body.fields?.name).toBe("latin_only");
    const added = await t.call("POST", "/api/expenses/categories", { token: manager, body: { name: "Maintenance" } });
    expect((added.body as ListItemDto[]).some((c) => c.name === "Maintenance")).toBe(true);
    expect((await t.call("POST", "/api/expenses/categories", { token: manager, body: { name: "maintenance" } })).body.code).toBe("NAME_TAKEN");
  });

  // Owner decision 02/11/2026 (review): a pending expense already left the drawer; it is taken off once.
  it("200 waiting, the drawer closed with 200 less, then approved: taken from the drawer once", async () => {
    const clerk = await employee("nightclerk", ["expenses.view", "expenses.create", "closing.view", "closing.create"]);
    expect((await receiveDrawer(t, clerk)).status).toBe(200);
    const before = (await balances()).drawer ?? 0;
    const e = (await addExpense(clerk, 20_000)).body as ExpenseDto;
    expect((await state(clerk)).expectedCashCents).toBe(before - 20_000);
    const closed = await close(clerk, before - 20_000);
    expect(closed.body).toMatchObject({ expectedCents: before - 20_000, countedCents: before - 20_000, differenceCents: 0 });
    expect((await balances()).drawer).toBe(before);
    const ok = await t.call("POST", `/api/expenses/${e.id}/approve`, { token: manager, body: { version: e.version } });
    expect(ok.body.status).toBe("approved");
    expect((await balances()).drawer).toBe(before - 20_000);
    // The next person finds exactly what the program expects: no gap.
    const st = await state(clerk);
    expect(st.expectedCashCents).toBe(before - 20_000);
    expect((await t.call("POST", "/api/drawer/receive", { token: clerk, body: { shownCents: st.balanceCents, countedCents: before - 20_000, reason: "" } })).status).toBe(200);
  });

  it("rejected after the closing: a shortage of the person who recorded it, who is told with the manager in copy", async () => {
    const clerk = (await t.login("nightclerk", "secret1")).accessToken;
    expect((await receiveDrawer(t, clerk)).status).toBe(200);
    const before = (await balances()).drawer ?? 0;
    const e = (await addExpense(clerk, 5_000)).body as ExpenseDto;
    expect((await close(clerk, before - 5_000)).body.differenceCents).toBe(0);
    const rejected = await t.call("POST", `/api/expenses/${e.id}/reject`, { token: manager, body: { version: e.version, reason: "Pas de facture" } });
    expect(rejected.body.status).toBe("rejected");
    expect((await balances()).drawer).toBe(before - 5_000);
    const moves = await ownerQuery(t.db, "SELECT amount_cents, note FROM financial_transactions WHERE kind = 'expense_rejected' AND expense_id = $1", [e.id]);
    expect(moves.rows).toEqual([{ amount_cents: "-5000", note: "Pas de facture" }]);
    expect(await recipientsOf("expense_rejected")).toEqual(["cc:manager", "to:nightclerk"]);
    expect(JSON.parse((await systemMessages("expense_rejected")).at(-1)?.body ?? "{}").params).toMatchObject({ employee: "NIGHTCLERK", amountCents: 5_000, reason: "Pas de facture" });
  });
});

describe("accounts: transfers, insurers, withdrawals (SPEC 17.1, 17.4)", () => {
  it("5 000 from the drawer to the safe, in one operation; more than the balance is refused", async () => {
    await receiveDrawer(t, manager);
    // Put exactly 5 000 MAD more in the drawer, then move it.
    await cashPolicy(manager, 500_000);
    const before = await balances();
    const key = randomUUID();
    const res = await transfer("drawer", "safe", 500_000, manager, key);
    expect(res.status).toBe(200);
    expect((await transfer("drawer", "safe", 500_000, manager, key)).status).toBe(200);
    const after = await balances();
    expect(after.drawer).toBe((before.drawer ?? 0) - 500_000);
    expect(after.safe).toBe((before.safe ?? 0) + 500_000);
    expect((await transfer("safe", "bank", (after.safe ?? 0) + 1)).body.code).toBe("INSUFFICIENT_BALANCE");
    expect((await transfer("safe", "safe", 1)).status).toBe(400);
    expect((await transfer("safe", "bank", 500_000)).status).toBe(200);
    const moves = (await t.call("GET", "/api/accounts/movements?account=safe", { token: manager })).body.items as MovementDto[];
    expect(moves.slice(0, 2).map((m) => m.kind)).toEqual(["transfer_out", "transfer_in"]);
    const group = await ownerQuery(t.db, "SELECT count(DISTINCT group_id) AS g, count(*) AS n FROM financial_transactions WHERE transfer_id IS NOT NULL");
    expect(Number(group.rows[0]?.n)).toBe(2 * Number(group.rows[0]?.g));
  });

  it("a payment to an insurer and a withdrawal; each reversed once, the original stays", async () => {
    const start = (await balances()).bank ?? 0;
    const pay1 = await t.call("POST", "/api/accounts/insurer-payments", { token: manager, body: { idempotencyKey: randomUUID(), insurerId: s.rma, amountCents: 200_000, reference: "VIR-001", note: "Octobre", coversMonth: "2026-10" } });
    expect(pay1.status).toBe(200);
    expect((await balances()).bank).toBe(start - 200_000);
    const reasons = (await t.call("GET", "/api/accounts/withdrawal-reasons", { token: manager })).body as ListItemDto[];
    expect(reasons.map((r) => r.code)).toEqual(["profits", "personal", "advance", "cash_expense", "other"]);
    const profits = reasons[0]?.id;
    expect((await t.call("POST", "/api/accounts/withdrawals", { token: manager, body: { idempotencyKey: randomUUID(), reasonId: profits, amountCents: 100_000 } })).status).toBe(400);
    expect((await t.call("POST", "/api/accounts/withdrawals", { token: manager, body: { idempotencyKey: randomUUID(), reasonId: profits, amountCents: 100_000, explanation: "Bénéfices" } })).status).toBe(200);
    expect((await balances()).bank).toBe(start - 300_000);
    expect((await t.call("POST", "/api/accounts/withdrawals", { token: manager, body: { idempotencyKey: randomUUID(), reasonId: profits, amountCents: 10_000_000, explanation: "Trop" } })).body.code).toBe("INSUFFICIENT_BALANCE");

    const moves = (await t.call("GET", "/api/accounts/movements?account=bank", { token: manager })).body.items as MovementDto[];
    const insurerMove = moves.find((m) => m.ref.type === "insurer_payment");
    expect(insurerMove?.ref).toMatchObject({ insurer: "RMA", reference: "VIR-001", reversed: false });
    const id = (insurerMove?.ref as { id: string }).id;
    expect((await t.call("POST", "/api/accounts/reverse", { token: manager, body: { idempotencyKey: randomUUID(), kind: "insurer_payment", id } })).status).toBe(400);
    expect((await t.call("POST", "/api/accounts/reverse", { token: manager, body: { idempotencyKey: randomUUID(), kind: "insurer_payment", id, reason: "Mauvais montant" } })).status).toBe(200);
    expect((await balances()).bank).toBe(start - 100_000);
    expect((await t.call("POST", "/api/accounts/reverse", { token: manager, body: { idempotencyKey: randomUUID(), kind: "insurer_payment", id, reason: "Encore" } })).body.code).toBe("ALREADY_REVERSED");
    const after = (await t.call("GET", "/api/accounts/movements?account=bank", { token: manager })).body.items as MovementDto[];
    expect(after.find((m) => m.ref.type === "insurer_payment" && !m.ref.isReversal)?.ref).toMatchObject({ reversed: true });
  });

  it("the bank may go below zero only when the manager allows it; never the drawer or the safe", async () => {
    const bank = (await balances()).bank ?? 0;
    const reasons = (await t.call("GET", "/api/accounts/withdrawal-reasons", { token: manager })).body as ListItemDto[];
    const body = () => ({ idempotencyKey: randomUUID(), reasonId: reasons[4]?.id, amountCents: bank + 10_000, explanation: "Test" });
    expect((await t.call("POST", "/api/accounts/withdrawals", { token: manager, body: body() })).body.code).toBe("INSUFFICIENT_BALANCE");
    expect((await t.call("PUT", "/api/accounts/bank-negative", { token: manager, body: { allow: true } })).status).toBe(200);
    expect((await t.call("POST", "/api/accounts/withdrawals", { token: manager, body: body() })).status).toBe(200);
    expect((await balances()).bank).toBe(-10_000);
    // Cannot forbid it again while below zero.
    expect((await t.call("PUT", "/api/accounts/bank-negative", { token: manager, body: { allow: false } })).body.code).toBe("INSUFFICIENT_BALANCE");
    await expect(ownerQuery(t.db, "UPDATE accounts SET allow_negative = true WHERE code = 'safe'")).rejects.toThrow(/accounts_negative_bank_only/);
  });

  it("employees never learn the safe and bank exist; a supervisor with the power sees them", async () => {
    const emp = await employee("plain", ["payments.view", "drawer_balance.view"]);
    for (const path of ["/api/accounts", "/api/accounts/movements?account=bank", "/api/accounts/movements?account=safe", "/api/accounts/withdrawal-reasons"]) {
      expect((await t.call("GET", path, { token: emp })).status).toBe(404);
    }
    expect((await t.call("GET", "/api/accounts/movements?account=drawer", { token: emp })).status).toBe(200);
    expect((await transfer("drawer", "safe", 1, emp)).status).toBe(403);
    const sup = await employee("treasurer", ["sup.transfers"], true);
    expect((await t.call("GET", "/api/accounts", { token: sup })).status).toBe(200);
    // Its power only: no payments to insurers, and only from the bank for a supervisor.
    expect((await t.call("POST", "/api/accounts/insurer-payments", { token: sup, body: { idempotencyKey: randomUUID(), insurerId: s.rma, amountCents: 1 } })).status).toBe(403);
    const payer = await employee("payer", ["sup.insurer_payments_withdrawals"], true);
    expect((await t.call("POST", "/api/accounts/insurer-payments", { token: payer, body: { idempotencyKey: randomUUID(), insurerId: s.rma, amountCents: 1, account: "safe", coversMonth: "2026-10" } })).status).toBe(403);
  });

  // Review 03/11/2026 (SPEC 7.2, 17.4): no trace of the safe or the bank for who may not know them.
  it("seeing the drawer only: the manager's moves show no other account, reference or note", async () => {
    await receiveDrawer(t, manager);
    await cashPolicy(manager, 30_000);
    expect((await t.call("POST", "/api/accounts/transfers", { token: manager, body: { idempotencyKey: randomUUID(), from: "drawer", to: "bank", amountCents: 10_000, reference: "Dépôt AWB" } })).status).toBe(200);
    const viewer = await employee("drawerseer", ["drawer_balance.view"]);
    const items = (await t.call("GET", "/api/accounts/movements?account=drawer", { token: viewer })).body.items as MovementDto[];
    expect(items.some((m) => m.ref.type === "transfer" || m.kind.startsWith("transfer_") || (m.note ?? "").includes("AWB"))).toBe(false);
    expect(items[0]).toMatchObject({ kind: "manager_out", amountCents: -10_000, note: null, ref: { type: "other" } });
    const mine = (await t.call("GET", "/api/accounts/movements?account=drawer", { token: manager })).body.items as MovementDto[];
    expect(mine[0]).toMatchObject({ kind: "transfer_out", ref: { type: "transfer", to: "bank" } });
  });

  it("searching the movements (04/12/2026): the manager finds a transfer by its reference; who sees the drawer only never finds the manager's moves by what is hidden", async () => {
    await receiveDrawer(t, manager);
    const client = await createClient(t, manager, { fullName: "Nabil SEARCHED" });
    const p = await mustCreatePolicy(t, manager, s, client, [await createVehicle(t, manager, client)], { totalAmountCents: 20_000, finance: { payments: [{ method: "cash", amountCents: 20_000 }] } });
    expect((await t.call("POST", "/api/accounts/transfers", { token: manager, body: { idempotencyKey: randomUUID(), from: "drawer", to: "bank", amountCents: 5_000, reference: "DEPOT-SRCH-77" } })).status).toBe(200);
    const find = async (account: string, q: string, token = manager) =>
      (await t.call("GET", `/api/accounts/movements?account=${account}&q=${encodeURIComponent(q)}`, { token })).body as { items: MovementDto[]; total: number };
    const mine = await find("drawer", "srch-77");
    expect(mine.total).toBe(1);
    expect(mine.items[0]).toMatchObject({ kind: "transfer_out", ref: { type: "transfer", reference: "DEPOT-SRCH-77" } });
    expect((await find("bank", "DEPOT-SRCH")).items[0]).toMatchObject({ kind: "transfer_in" });
    expect((await find("drawer", p.policyNumber)).items.map((m) => m.kind)).toEqual(["payment_cash"]);
    expect((await find("drawer", "nabil searched")).total).toBe(1);
    expect((await find("drawer", "zzz-nothing")).total).toBe(0);
    // Who sees the drawer only: the client's payment yes; the manager's move by its reference, never.
    const viewer = await employee("drawersearch", ["drawer_balance.view"]);
    expect((await find("drawer", "DEPOT-SRCH-77", viewer)).total).toBe(0);
    expect((await find("drawer", "nabil searched", viewer)).total).toBe(1);
  });

  it("an expense paid from the bank shows no account to an employee; a supervisor without the bank pays from the drawer only", async () => {
    await receiveDrawer(t, manager);
    const e = (await addExpense(manager, 1_000)).body as ExpenseDto;
    expect((await t.call("POST", `/api/expenses/${e.id}/approve`, { token: manager, body: { version: e.version, account: "bank" } })).body.status).toBe("approved");
    const viewer = await employee("expseer", ["expenses.view"]);
    const list = (await t.call("GET", "/api/expenses?status=approved", { token: viewer })).body.items as ExpenseDto[];
    expect(list.find((x) => x.id === e.id)?.account).toBeNull();
    expect(((await t.call("GET", "/api/expenses?status=approved", { token: manager })).body.items as ExpenseDto[]).find((x) => x.id === e.id)?.account).toBe("bank");
    const sup = await employee("drawerapprover", ["expenses.view", "sup.approve_expenses"], true);
    const second = (await addExpense(manager, 500)).body as ExpenseDto;
    expect((await t.call("POST", `/api/expenses/${second.id}/approve`, { token: sup, body: { version: second.version, account: "bank" } })).status).toBe(403);
    expect((await t.call("POST", `/api/expenses/${second.id}/approve`, { token: sup, body: { version: second.version, account: "drawer" } })).body.status).toBe("approved");
  });

  it("movements, transfers and reversals cannot be changed or deleted", async () => {
    await expect(ownerQuery(t.db, "UPDATE transfers SET amount_cents = 1")).rejects.toThrow(/append-only/);
    await expect(ownerQuery(t.db, "DELETE FROM bank_withdrawals")).rejects.toThrow(/append-only/);
    await expect(ownerQuery(t.db, "UPDATE drawer_session_members SET counted_cents = 0")).rejects.toThrow(/append-only/);
    await expect(appQuery(t, "DELETE FROM expenses")).rejects.toThrow(/permission denied/);
    await expect(appQuery(t, "UPDATE transfers SET reference = 'x'")).rejects.toThrow(/permission denied/);
  });
});

describe("payments to an insurer: the month and the policies (owner decision 03/12/2026)", () => {
  const candidates = (insurerId: string, month: string, token = manager, earlier = false) =>
    t.call("GET", `/api/accounts/insurer-payments/candidates?insurerId=${insurerId}&month=${month}${earlier ? "&earlier=true" : ""}`, { token });
  const payInsurer = (body: Record<string, unknown>, token = manager) =>
    t.call("POST", "/api/accounts/insurer-payments", { token, body: { idempotencyKey: randomUUID(), insurerId: s.rma, amountCents: 1_000_000, reference: "VIR-OCT", ...body } });
  const remittance = async (policyId: string, token = manager) => t.call("GET", `/api/accounts/remittance/${policyId}`, { token });
  /** RMA policies starting on the given days (long before the other policies of this file). */
  async function startingOn(days: string[]): Promise<PolicyDto[]> {
    const out: PolicyDto[] = [];
    for (const [i, day] of days.entries()) {
      const client = await createClient(t, manager);
      const p = await mustCreatePolicy(t, manager, s, client, [await createVehicle(t, manager, client)], { totalAmountCents: 100_000 + i });
      await setPeriod(t, p.id, day, `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`);
      out.push(p);
    }
    return out;
  }
  let october: PolicyDto[] = [];

  it("October to RMA covers 9 of the 10 policies; the tenth stays to pay; never twice; a reversal frees them", async () => {
    expect((await t.call("PUT", "/api/accounts/bank-negative", { token: manager, body: { allow: true } })).status).toBe(200);
    october = await startingOn(Array.from({ length: 10 }, (_, i) => `2025-10-${String(5 + i).padStart(2, "0")}`));
    const list = (await candidates(s.rma, "2025-10")).body as RemittanceCandidateDto[];
    expect(list.map((c) => c.policyId)).toEqual(october.map((p) => p.id));
    expect(list[0]).toMatchObject({ policyNumber: october[0]?.policyNumber, startDate: "2025-10-05", totalAmountCents: 100_000, validity: "active" });
    const nine = list.slice(0, 9).map((c) => c.periodId);
    const tenth = list[9]?.periodId as string;
    expect((await payInsurer({ coversMonth: "2025-10", periodIds: nine })).status).toBe(200);
    expect(((await candidates(s.rma, "2025-10")).body as RemittanceCandidateDto[]).map((c) => c.periodId)).toEqual([tenth]);

    // Never twice, never a period starting after the month, never another insurer's; the month is required.
    expect((await payInsurer({ coversMonth: "2025-10", periodIds: [nine[0]] })).body.fields?.periodIds).toBe("period_already_covered");
    expect((await payInsurer({ coversMonth: "2025-09", periodIds: [tenth] })).body.fields?.periodIds).toBe("period_after_month");
    expect((await payInsurer({ insurerId: s.other, coversMonth: "2025-10", periodIds: [tenth] })).body.fields?.periodIds).toBe("period_other_insurer");
    expect((await payInsurer({ coversMonth: "2025-13", periodIds: [] })).body.fields?.coversMonth).toBe("month_format");
    expect((await payInsurer({ coversMonth: "2025-10", periodIds: [tenth, tenth] })).body.fields?.periodIds).toBe("period_twice");
    expect((await payInsurer({ coversMonth: "2025-10", periodIds: [randomUUID()] })).status).toBe(404);

    // The policy page: which payment covers each period, or none.
    const paid = (await remittance(october[0]?.id as string)).body as PolicyRemittanceDto[];
    expect(paid[0]?.payment).toMatchObject({ coversMonth: "2025-10", reference: "VIR-OCT", amountCents: 1_000_000 });
    expect(((await remittance(october[9]?.id as string)).body as PolicyRemittanceDto[])[0]?.payment).toBeNull();
    // The bank movements show the month and how many policies.
    const moves = (await t.call("GET", "/api/accounts/movements?account=bank", { token: manager })).body.items as MovementDto[];
    const move = moves.find((m) => m.ref.type === "insurer_payment" && m.ref.reference === "VIR-OCT" && !m.ref.isReversal);
    expect(move?.ref).toMatchObject({ coversMonth: "2025-10", periods: 9 });

    // Reversed: the nine are free again; the reversal keeps the month; the links stay as a trace.
    const id = (move?.ref as { id: string }).id;
    expect((await t.call("POST", "/api/accounts/reverse", { token: manager, body: { idempotencyKey: randomUUID(), kind: "insurer_payment", id, reason: "Mauvais mois" } })).status).toBe(200);
    expect((await candidates(s.rma, "2025-10")).body).toHaveLength(10);
    expect(((await remittance(october[0]?.id as string)).body as PolicyRemittanceDto[])[0]?.payment).toBeNull();
    const rev = await ownerQuery(t.db, "SELECT to_char(covers_month, 'YYYY-MM') AS m FROM insurer_payments WHERE reverses_id = $1", [id]);
    expect(rev.rows[0]?.m).toBe("2025-10");
    expect(Number((await ownerQuery(t.db, "SELECT count(*) AS n FROM insurer_payment_periods WHERE insurer_payment_id = $1", [id])).rows[0]?.n)).toBe(9);
    await expect(ownerQuery(t.db, "DELETE FROM insurer_payment_periods WHERE insurer_payment_id = $1", [id])).rejects.toThrow(/append-only/);
    // And linked again to a new payment.
    expect((await payInsurer({ coversMonth: "2025-10", periodIds: nine, reference: "VIR-OCT-2" })).status).toBe(200);
    expect((await candidates(s.rma, "2025-10")).body).toHaveLength(1);
  });

  it("the month alone by default; with the earlier months, what is still unpaid from before; never what came after", async () => {
    const [september] = await startingOn(["2025-09-20"]);
    const sept = (await candidates(s.rma, "2025-09")).body as RemittanceCandidateDto[];
    expect(sept.map((c) => c.policyId)).toEqual([september?.id]);
    // October alone: the unpaid tenth of October, not September.
    expect(((await candidates(s.rma, "2025-10")).body as RemittanceCandidateDto[]).map((c) => c.policyId)).toEqual([october[9]?.id]);
    expect(((await candidates(s.rma, "2025-10", manager, true)).body as RemittanceCandidateDto[]).map((c) => c.policyId)).toEqual([september?.id, october[9]?.id]);
    // November alone has nothing; with the earlier months, September and the tenth of October.
    expect((await candidates(s.rma, "2025-11")).body).toEqual([]);
    const nov = (await candidates(s.rma, "2025-11", manager, true)).body as RemittanceCandidateDto[];
    expect(nov.map((c) => c.policyId)).toEqual([september?.id, october[9]?.id]);
    // A payment for November may still cover the earlier unpaid ones.
    expect((await payInsurer({ coversMonth: "2025-11", periodIds: [nov[0]?.periodId], reference: "VIR-NOV" })).status).toBe(200);
    expect(((await candidates(s.rma, "2025-11", manager, true)).body as RemittanceCandidateDto[]).map((c) => c.policyId)).toEqual([october[9]?.id]);
    // Annulled or cancelled periods are listed too, marked.
    await ownerQuery(t.db, "UPDATE policy_periods SET validity_status = 'annulled' WHERE policy_id = $1", [october[9]?.id]);
    expect(((await candidates(s.rma, "2025-11", manager, true)).body as RemittanceCandidateDto[])[0]?.validity).toBe("annulled");
    expect((await t.call("GET", `/api/accounts/insurer-payments/candidates?insurerId=${s.rma}&month=2025-11&earlier=yes`, { token: manager })).status).toBe(400);
  });

  it("two payments at the same moment never cover the same period", async () => {
    const [p] = await startingOn(["2025-08-10"]);
    const period = ((await candidates(s.rma, "2025-08")).body as RemittanceCandidateDto[]).find((c) => c.policyId === p?.id)?.periodId;
    const [a, b] = await Promise.all([payInsurer({ coversMonth: "2025-08", periodIds: [period] }), payInsurer({ coversMonth: "2025-08", periodIds: [period] })]);
    expect([a.status, b.status].sort()).toEqual([200, 400]);
  });

  it("only who sees the safe and the bank: employees see none of it", async () => {
    const policyId = october[0]?.id as string;
    const emp = await employee("remitemp", ["policies.view", "payments.view", "debts.view"]);
    expect((await candidates(s.rma, "2025-10", emp)).status).toBe(403);
    expect((await remittance(policyId, emp)).status).toBe(404);
    // A supervisor with "transfers" sees the bank (and so the payment of each period), but may not pay.
    const sup = await employee("remitsup", ["sup.transfers"], true);
    expect((await remittance(policyId, sup)).status).toBe(200);
    expect((await candidates(s.rma, "2025-10", sup)).status).toBe(403);
    const payer = await employee("remitpayer", ["sup.insurer_payments_withdrawals"], true);
    expect((await candidates(s.rma, "2025-10", payer)).status).toBe(200);
    expect((await remittance(randomUUID())).status).toBe(404);
  });
});
