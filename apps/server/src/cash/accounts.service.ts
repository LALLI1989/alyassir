import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { asc, eq, sql, type SQL } from "drizzle-orm";
import { schema, type AccountCode } from "@alyassir/db";
import { businessDay, canSeeSafeAndBank, transferProblem } from "@alyassir/domain";
import type { AccountDto, ListItemDto, MovementDto, MovementSearch, Page, PermissionCode, PolicyRemittanceDto, RemittanceCandidateDto } from "@alyassir/shared";
import { AuditService } from "../audit/audit.service";
import { AccessService } from "../common/access.service";
import type { AuthUser, RequestContext } from "../common/context";
import { requestHash, rethrowConstraint } from "../common/db-errors";
import { ApiException } from "../common/errors";
import { clientIdsMatching, likePattern, policyIdsMatching } from "../common/search";
import { DatabaseService, type Tx } from "../database.service";
import { lockAccounts, post } from "../money/ledger";
import { RealtimeService } from "../realtime/realtime.service";
import { isHistorical, opDay } from "../common/clock";

type Reversible = "transfer" | "insurer_payment" | "withdrawal";

/**
 * A policy period is covered by a payment to its insurer while that payment is not a reversal and has
 * not been reversed (owner decision 03/12/2026). Expects the period as `pp`.
 */
export const COVERED = sql`EXISTS (
  SELECT 1 FROM insurer_payment_periods rl JOIN insurer_payments rip ON rip.id = rl.insurer_payment_id
  WHERE rl.period_id = pp.id AND rip.reverses_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM insurer_payments rx WHERE rx.reverses_id = rip.id))`;

/** The first day of the month after "2026-10": periods starting before it may be covered. */
const monthEnd = (month: string) => sql`(${`${month}-01`}::date + interval '1 month')`;

const POWER: Record<Reversible, PermissionCode> = {
  transfer: "sup.transfers",
  insurer_payment: "sup.insurer_payments_withdrawals",
  withdrawal: "sup.insurer_payments_withdrawals",
};

/**
 * Drawer, safe and bank (SPEC 17.1, 17.4). Safe and bank exist only for the manager and for a
 * supervisor with "transfers" or "payments to insurers and withdrawals" (owner decision 27/10/2026);
 * for anyone else they answer "not found", so their existence is not revealed. Nothing is edited or
 * deleted: a mistake is corrected by a documented reverse movement.
 */
@Injectable()
export class AccountsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  private changed(): void {
    this.realtime.notifyAll("accounts");
  }

  seesVault(user: AuthUser): boolean {
    return canSeeSafeAndBank({ role: user.role, isSupervisor: user.isSupervisor, granted: user.permissions });
  }

  private requireVault(user: AuthUser): void {
    if (!this.seesVault(user)) throw new ApiException("NOT_FOUND");
  }

  async balances(user: AuthUser): Promise<AccountDto[]> {
    this.requireVault(user);
    const rows = await this.database.db.select().from(schema.accounts).orderBy(asc(schema.accounts.lockOrder));
    return rows.map((r) => ({ code: r.code, balanceCents: r.balanceCents, allowNegative: r.allowNegative }));
  }

  async movements(user: AuthUser, q: MovementSearch): Promise<Page<MovementDto> & { balanceCents: number }> {
    const vault = this.seesVault(user);
    if (q.account === "drawer") {
      if (!vault && !this.access.has(user, "drawer_balance.view")) throw new ApiException("FORBIDDEN");
    } else this.requireVault(user);
    const db = this.database.db;
    const where = sql`t.account_code = ${q.account}
      ${q.from ? sql`AND t.business_date >= ${q.from}::date` : sql``}
      ${q.to ? sql`AND t.business_date <= ${q.to}::date` : sql``}
      ${this.movementSearch(q.q.trim(), vault)}`;
    const res = await db.execute<Record<string, unknown>>(sql`
      SELECT t.id, t.group_id, t.account_code, t.amount_cents, t.kind, to_char(t.business_date, 'YYYY-MM-DD') AS business_date, t.created_at, t.note, t.correction_id,
        u.display_name AS user_name,
        pol.policy_number, CASE WHEN cl.kind = 'company' AND cl.company_name IS NOT NULL THEN cl.company_name ELSE cl.full_name END AS client_name,
        rpol.policy_number AS refund_policy,
        ec.code AS cat_code, ec.name AS cat_name,
        tr.id AS tr_id, tr.from_account, tr.to_account, tr.reference AS tr_ref, tr.reverses_id AS tr_rev,
        EXISTS (SELECT 1 FROM transfers x WHERE x.reverses_id = tr.id) AS tr_reversed,
        ip.id AS ip_id, ins.name AS insurer, ip.reference AS ip_ref, ip.reverses_id AS ip_rev, to_char(ip.covers_month, 'YYYY-MM') AS ip_month,
        (SELECT count(*) FROM insurer_payment_periods l WHERE l.insurer_payment_id = ip.id) AS ip_periods,
        EXISTS (SELECT 1 FROM insurer_payments x WHERE x.reverses_id = ip.id) AS ip_reversed,
        bw.id AS bw_id, wr.code AS wr_code, wr.name AS wr_name, bw.explanation, bw.reverses_id AS bw_rev,
        EXISTS (SELECT 1 FROM bank_withdrawals x WHERE x.reverses_id = bw.id) AS bw_reversed
      FROM financial_transactions t
      LEFT JOIN users u ON u.id = t.user_id
      LEFT JOIN payments p ON p.id = t.payment_id
      LEFT JOIN policies pol ON pol.id = p.policy_id
      LEFT JOIN clients cl ON cl.id = p.client_id
      LEFT JOIN refunds rf ON rf.id = t.refund_id
      LEFT JOIN policies rpol ON rpol.id = rf.policy_id
      LEFT JOIN expenses e ON e.id = t.expense_id
      LEFT JOIN expense_categories ec ON ec.id = e.category_id
      LEFT JOIN transfers tr ON tr.id = t.transfer_id
      LEFT JOIN insurer_payments ip ON ip.id = t.insurer_payment_id
      LEFT JOIN insurers ins ON ins.id = ip.insurer_id
      LEFT JOIN bank_withdrawals bw ON bw.id = t.withdrawal_id
      LEFT JOIN withdrawal_reasons wr ON wr.id = bw.reason_id
      WHERE ${where}
      ORDER BY t.id DESC
      LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`);
    const total = await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM financial_transactions t WHERE ${where}`);
    const [acc] = await db.select().from(schema.accounts).where(eq(schema.accounts.code, q.account));
    const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
    const items: MovementDto[] = res.rows.map((r) => {
      let ref: MovementDto["ref"] = { type: "other" };
      if (r.tr_id) ref = { type: "transfer", id: String(r.tr_id), from: r.from_account as AccountCode, to: r.to_account as AccountCode, reference: String(r.tr_ref ?? ""), reversed: Boolean(r.tr_reversed), isReversal: r.tr_rev !== null };
      else if (r.ip_id) ref = { type: "insurer_payment", id: String(r.ip_id), insurer: String(r.insurer ?? ""), reference: String(r.ip_ref ?? ""), reversed: Boolean(r.ip_reversed), isReversal: r.ip_rev !== null, coversMonth: s(r.ip_month), periods: Number(r.ip_periods ?? 0) };
      else if (r.bw_id) ref = { type: "withdrawal", id: String(r.bw_id), reason: { code: s(r.wr_code), name: s(r.wr_name) }, explanation: String(r.explanation ?? ""), reversed: Boolean(r.bw_reversed), isReversal: r.bw_rev !== null };
      else if (r.cat_code !== null || r.cat_name !== null) ref = { type: "expense", category: { code: s(r.cat_code), name: s(r.cat_name) } };
      else if (r.refund_policy !== null) ref = { type: "refund", policyNumber: s(r.refund_policy) };
      else if (r.policy_number !== null) ref = { type: "payment", policyNumber: s(r.policy_number), clientName: s(r.client_name) };
      const amountCents = Number(r.amount_cents);
      // Someone who may not know the safe and the bank (SPEC 7.2, 17.4): the manager's moves of the
      // drawer (transfers, payments to insurers, their reversals) show no other account, reference or note.
      if (!vault && (ref.type === "transfer" || ref.type === "insurer_payment" || ref.type === "withdrawal")) {
        const hidden: MovementDto = {
          id: Number(r.id),
          groupId: String(r.group_id),
          account: r.account_code as AccountCode,
          amountCents,
          kind: amountCents > 0 ? "manager_in" : "manager_out",
          businessDate: String(r.business_date),
          createdAt: new Date(r.created_at as string).toISOString(),
          userName: s(r.user_name),
          note: null,
          correction: r.correction_id !== null && r.correction_id !== undefined,
          ref: { type: "other" },
        };
        return hidden;
      }
      const dto: MovementDto = {
        id: Number(r.id),
        groupId: String(r.group_id),
        account: r.account_code as AccountCode,
        amountCents,
        kind: String(r.kind),
        businessDate: String(r.business_date),
        createdAt: new Date(r.created_at as string).toISOString(),
        userName: s(r.user_name),
        note: s(r.note),
        correction: r.correction_id !== null && r.correction_id !== undefined,
        ref,
      };
      return dto;
    });
    return { items, total: Number(total.rows[0]?.n ?? 0), page: q.page, pageSize: q.pageSize, balanceCents: acc?.balanceCents ?? 0 };
  }

  /**
   * The search box of the movements (owner decision 04/12/2026): policy, client, reference, insurer,
   * reason or note. Someone who may not know the safe and the bank sees the manager's moves of the
   * drawer without their reference or note, so the search never looks there for them either.
   */
  private movementSearch(text: string, vault: boolean): SQL {
    if (!text) return sql``;
    const like = likePattern(text);
    const managerMove = sql`(t.transfer_id IS NOT NULL OR t.insurer_payment_id IS NOT NULL OR t.withdrawal_id IS NOT NULL)`;
    return sql`AND (
      t.payment_id IN (SELECT id FROM payments WHERE client_id IN ${clientIdsMatching(text)} OR policy_id IN ${policyIdsMatching(text)})
      OR t.refund_id IN (SELECT id FROM refunds WHERE policy_id IN ${policyIdsMatching(text)})
      OR t.expense_id IN (SELECT e.id FROM expenses e JOIN expense_categories ec ON ec.id = e.category_id WHERE e.note ILIKE ${like} OR ec.name ILIKE ${like})
      ${vault
        ? sql`OR t.note ILIKE ${like}
          OR t.transfer_id IN (SELECT id FROM transfers WHERE reference ILIKE ${like})
          OR t.insurer_payment_id IN (SELECT ip.id FROM insurer_payments ip JOIN insurers i ON i.id = ip.insurer_id WHERE ip.reference ILIKE ${like} OR ip.note ILIKE ${like} OR i.name ILIKE ${like})
          OR t.withdrawal_id IN (SELECT id FROM bank_withdrawals WHERE explanation ILIKE ${like} OR reference ILIKE ${like})`
        : sql`OR (t.note ILIKE ${like} AND NOT ${managerMove})`}
    )`;
  }

  /** Same key, same request: done once (SPEC 4.6). Returns true when it was already done. */
  private async once(tx: Tx, table: "transfers" | "insurer_payments" | "bank_withdrawals", key: string, hash: string): Promise<boolean> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 7))`);
    const res = await tx.execute<{ request_hash: string }>(sql`SELECT request_hash FROM ${sql.identifier(table)} WHERE idempotency_key = ${key}::uuid`);
    const done = res.rows[0];
    if (!done) return false;
    if (done.request_hash !== hash) throw new ApiException("IDEMPOTENCY_MISMATCH");
    return true;
  }

  /** The manager (or a supervisor with "transfers") moves money: one out and one in, together. */
  async transfer(ctx: RequestContext, user: AuthUser, input: { idempotencyKey: string; from: AccountCode; to: AccountCode; amountCents: number; reference: string }): Promise<AccountDto[]> {
    const problem = transferProblem(input.from, input.to, input.amountCents);
    if (problem) throw new ApiException(problem === "SAME_ACCOUNT" ? "SAME_ACCOUNT" : "VALIDATION");
    const hash = requestHash("account.transfer", "", input);
    try {
      await this.database.db.transaction(async (tx) => {
        if (await this.once(tx, "transfers", input.idempotencyKey, hash)) return;
        await this.insertTransfer(tx, ctx, user, { ...input, requestHash: hash });
      });
    } catch (error) {
      rethrowConstraint(error);
    }
    this.changed();
    return this.balances(user);
  }

  /** The transfer itself, in the caller's transaction, on the operation date (also used by the manager's corrections). */
  async insertTransfer(
    tx: Tx,
    ctx: RequestContext,
    user: AuthUser,
    input: { idempotencyKey: string; requestHash: string; from: AccountCode; to: AccountCode; amountCents: number; reference: string },
  ): Promise<string> {
    await lockAccounts(tx, [input.from, input.to], { holder: user.id });
    const today = opDay();
    const [row] = await tx
      .insert(schema.transfers)
      .values({ isHistorical: isHistorical(),  idempotencyKey: input.idempotencyKey, requestHash: input.requestHash, fromAccount: input.from, toAccount: input.to, amountCents: input.amountCents, businessDate: today, reference: input.reference, createdBy: user.id })
      .returning();
    if (!row) throw new ApiException("INTERNAL");
    const groupId = randomUUID();
    await post(tx, { groupId, account: input.from, amountCents: -input.amountCents, kind: "transfer_out", businessDate: today, userId: user.id, transferId: row.id, note: input.reference || null });
    await post(tx, { groupId, account: input.to, amountCents: input.amountCents, kind: "transfer_in", businessDate: today, userId: user.id, transferId: row.id, note: input.reference || null });
    await this.audit.record(tx, ctx, { action: "account.transfer", entityType: "transfer", entityId: row.id, after: { from: input.from, to: input.to, amountCents: input.amountCents, reference: input.reference } });
    return row.id;
  }

  /**
   * Policy periods of one insurer that a payment for `month` may cover (owner decision 03/12/2026),
   * not yet covered by a standing payment: those starting in that month, and with `earlier` also those
   * starting before it. Annulled and cancelled ones are listed too, marked: the agency may still owe
   * the insurer for them.
   */
  async remittanceCandidates(user: AuthUser, q: { insurerId: string; month: string; earlier: boolean }): Promise<RemittanceCandidateDto[]> {
    this.requireVault(user);
    return this.periodRows(sql`p.insurer_id = ${q.insurerId}::uuid AND pp.start_date < ${monthEnd(q.month)}
        ${q.earlier ? sql`` : sql`AND pp.start_date >= ${`${q.month}-01`}::date`}
        AND NOT ${COVERED}`);
  }

  /** The periods a payment to an insurer covers, to correct it (manager's corrections, 05/12/2026). */
  async coveredBy(insurerPaymentId: string): Promise<RemittanceCandidateDto[]> {
    return this.periodRows(sql`pp.id IN (SELECT period_id FROM insurer_payment_periods WHERE insurer_payment_id = ${insurerPaymentId}::uuid)`);
  }

  private async periodRows(where: SQL): Promise<RemittanceCandidateDto[]> {
    const res = await this.database.db.execute<Record<string, unknown>>(sql`
      SELECT pp.id, pp.policy_id, p.policy_number, pp.seq, to_char(pp.start_date, 'YYYY-MM-DD') AS start_date, to_char(pp.end_date, 'YYYY-MM-DD') AS end_date,
        pp.total_amount_cents, pp.validity_status,
        CASE WHEN c.kind = 'company' AND c.company_name IS NOT NULL THEN c.company_name ELSE c.full_name END AS client_name
      FROM policy_periods pp
      JOIN policies p ON p.id = pp.policy_id
      JOIN clients c ON c.id = p.client_id
      WHERE ${where}
      ORDER BY pp.start_date, p.policy_number, pp.seq
      LIMIT 5000`);
    return res.rows.map((r) => ({
      periodId: String(r.id),
      policyId: String(r.policy_id),
      policyNumber: String(r.policy_number),
      clientName: String(r.client_name ?? ""),
      seq: Number(r.seq),
      startDate: String(r.start_date),
      endDate: String(r.end_date),
      totalAmountCents: Number(r.total_amount_cents),
      validity: r.validity_status as RemittanceCandidateDto["validity"],
    }));
  }

  /** For each period of a policy, the payment to the insurer that covers it (safe and bank viewers only). */
  async policyRemittance(user: AuthUser, policyId: string): Promise<PolicyRemittanceDto[]> {
    this.requireVault(user);
    const res = await this.database.db.execute<Record<string, unknown>>(sql`
      SELECT pp.id, pp.seq, to_char(pp.start_date, 'YYYY-MM-DD') AS start_date,
        pay.id AS pay_id, pay.business_date, pay.covers_month, pay.reference, pay.amount_cents
      FROM policy_periods pp
      LEFT JOIN LATERAL (
        SELECT rip.id, to_char(rip.business_date, 'YYYY-MM-DD') AS business_date, to_char(rip.covers_month, 'YYYY-MM') AS covers_month, rip.reference, rip.amount_cents
        FROM insurer_payment_periods rl JOIN insurer_payments rip ON rip.id = rl.insurer_payment_id
        WHERE rl.period_id = pp.id AND rip.reverses_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM insurer_payments rx WHERE rx.reverses_id = rip.id)
        LIMIT 1
      ) pay ON true
      WHERE pp.policy_id = ${policyId}::uuid
      ORDER BY pp.seq`);
    if (!res.rows.length) throw new ApiException("NOT_FOUND");
    return res.rows.map((r) => ({
      periodId: String(r.id),
      seq: Number(r.seq),
      startDate: String(r.start_date),
      payment: r.pay_id
        ? { id: String(r.pay_id), businessDate: String(r.business_date), coversMonth: r.covers_month === null ? null : String(r.covers_month), reference: String(r.reference ?? ""), amountCents: Number(r.amount_cents) }
        : null,
    }));
  }

  /**
   * Payment to an insurer (SPEC 17.4): from the bank by default; the manager may choose drawer or safe.
   * Owner decision 03/12/2026: it names the month it covers and the policy periods it pays (follow-up
   * only). A period is covered by one standing payment at a time; a reversal frees it.
   */
  async payInsurer(
    ctx: RequestContext,
    user: AuthUser,
    input: { idempotencyKey: string; insurerId: string; account: AccountCode; amountCents: number; reference: string; note: string; coversMonth: string; periodIds: string[] },
  ): Promise<AccountDto[]> {
    if (input.account !== "bank" && user.role !== "manager") throw new ApiException("FORBIDDEN");
    const hash = requestHash("account.insurer_payment", "", input);
    try {
      await this.database.db.transaction(async (tx) => {
        if (await this.once(tx, "insurer_payments", input.idempotencyKey, hash)) return;
        await this.insertInsurerPayment(tx, ctx, user, { ...input, requestHash: hash });
      });
    } catch (error) {
      rethrowConstraint(error);
    }
    this.changed();
    return this.balances(user);
  }

  /** The payment to an insurer itself, in the caller's transaction (also used by the manager's corrections). */
  async insertInsurerPayment(
    tx: Tx,
    ctx: RequestContext,
    user: AuthUser,
    input: { idempotencyKey: string; requestHash: string; insurerId: string; account: AccountCode; amountCents: number; reference: string; note: string; coversMonth: string; periodIds: string[] },
  ): Promise<string> {
    const [insurer] = await tx.select().from(schema.insurers).where(eq(schema.insurers.id, input.insurerId));
    if (!insurer) throw new ApiException("NOT_FOUND");
    // Two payments to the same insurer at once must not cover the same period.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`insurer-pay:${input.insurerId}`}, 7))`);
    let premiumsCents = 0;
    if (input.periodIds.length) {
      const found = await tx.execute<{ id: string; insurer_id: string; in_month: boolean; covered: boolean; total_amount_cents: string }>(sql`
        SELECT pp.id, p.insurer_id, pp.start_date < ${monthEnd(input.coversMonth)} AS in_month, ${COVERED} AS covered, pp.total_amount_cents
        FROM policy_periods pp JOIN policies p ON p.id = pp.policy_id
        WHERE pp.id IN (${sql.join(input.periodIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
      if (found.rows.length !== input.periodIds.length) throw new ApiException("NOT_FOUND");
      for (const r of found.rows) {
        if (r.insurer_id !== input.insurerId.toLowerCase()) throw new ApiException("VALIDATION", { fields: { periodIds: "period_other_insurer" } });
        if (!r.in_month) throw new ApiException("VALIDATION", { fields: { periodIds: "period_after_month" } });
        if (r.covered) throw new ApiException("VALIDATION", { fields: { periodIds: "period_already_covered" } });
        premiumsCents += Number(r.total_amount_cents);
      }
    }
    await lockAccounts(tx, [input.account], { holder: user.id });
    const today = opDay();
    const [row] = await tx
      .insert(schema.insurerPayments)
      .values({ isHistorical: isHistorical(),  idempotencyKey: input.idempotencyKey, requestHash: input.requestHash, insurerId: input.insurerId, accountCode: input.account, amountCents: input.amountCents, businessDate: today, reference: input.reference, note: input.note, coversMonth: `${input.coversMonth}-01`, createdBy: user.id })
      .returning();
    if (!row) throw new ApiException("INTERNAL");
    if (input.periodIds.length) await tx.insert(schema.insurerPaymentPeriods).values(input.periodIds.map((periodId) => ({ insurerPaymentId: row.id, periodId })));
    await post(tx, { groupId: randomUUID(), account: input.account, amountCents: -input.amountCents, kind: "insurer_payment", businessDate: today, userId: user.id, insurerPaymentId: row.id, note: input.note || null });
    await this.audit.record(tx, ctx, {
      action: "account.insurer_payment",
      entityType: "insurer_payment",
      entityId: row.id,
      after: { insurer: insurer.name, account: input.account, amountCents: input.amountCents, reference: input.reference, coversMonth: input.coversMonth, periods: input.periodIds.length, premiumsCents },
    });
    return row.id;
  }

  /** Withdrawal from the bank, with a reason from the list and an explanation (SPEC 17.4). */
  async withdraw(ctx: RequestContext, user: AuthUser, input: { idempotencyKey: string; reasonId: string; amountCents: number; explanation: string; reference: string }): Promise<AccountDto[]> {
    const hash = requestHash("account.withdrawal", "", input);
    try {
      await this.database.db.transaction(async (tx) => {
        if (await this.once(tx, "bank_withdrawals", input.idempotencyKey, hash)) return;
        await this.insertWithdrawal(tx, ctx, user, { ...input, requestHash: hash });
      });
    } catch (error) {
      rethrowConstraint(error);
    }
    this.changed();
    return this.balances(user);
  }

  /** The withdrawal itself, in the caller's transaction (also used by the manager's corrections). */
  async insertWithdrawal(
    tx: Tx,
    ctx: RequestContext,
    user: AuthUser,
    input: { idempotencyKey: string; requestHash: string; reasonId: string; amountCents: number; explanation: string; reference: string },
  ): Promise<string> {
    const [reason] = await tx.select().from(schema.withdrawalReasons).where(eq(schema.withdrawalReasons.id, input.reasonId));
    if (!reason || reason.archivedAt) throw new ApiException("NOT_FOUND");
    await lockAccounts(tx, ["bank"]);
    const today = opDay();
    const [row] = await tx
      .insert(schema.bankWithdrawals)
      .values({ isHistorical: isHistorical(),  idempotencyKey: input.idempotencyKey, requestHash: input.requestHash, reasonId: input.reasonId, amountCents: input.amountCents, businessDate: today, explanation: input.explanation, reference: input.reference, createdBy: user.id })
      .returning();
    if (!row) throw new ApiException("INTERNAL");
    await post(tx, { groupId: randomUUID(), account: "bank", amountCents: -input.amountCents, kind: "bank_withdrawal", businessDate: today, userId: user.id, withdrawalId: row.id, note: input.explanation });
    await this.audit.record(tx, ctx, { action: "account.withdrawal", entityType: "bank_withdrawal", entityId: row.id, after: { reason: reason.code ?? reason.name, amountCents: input.amountCents, explanation: input.explanation } });
    return row.id;
  }

  /** A documented reverse movement: the original stays visible, and can be reversed only once. */
  async reverse(ctx: RequestContext, user: AuthUser, input: { idempotencyKey: string; kind: Reversible; id: string; reason: string }): Promise<AccountDto[]> {
    if (!this.access.has(user, POWER[input.kind])) throw new ApiException("FORBIDDEN");
    const hash = requestHash("account.reverse", input.id, input);
    const table = input.kind === "transfer" ? "transfers" : input.kind === "insurer_payment" ? "insurer_payments" : "bank_withdrawals";
    try {
      await this.database.db.transaction(async (tx) => {
        if (await this.once(tx, table, input.idempotencyKey, hash)) return;
        await this.reverseIn(tx, ctx, user, { ...input, requestHash: hash });
      });
    } catch (error) {
      rethrowConstraint(error);
    }
    this.changed();
    return this.balances(user);
  }

  /** The reverse movement itself, in the caller's transaction, on the operation date (also used by the manager's corrections). */
  async reverseIn(tx: Tx, ctx: RequestContext, user: AuthUser, input: { idempotencyKey: string; requestHash: string; kind: Reversible; id: string; reason: string }): Promise<void> {
    const table = input.kind === "transfer" ? "transfers" : input.kind === "insurer_payment" ? "insurer_payments" : "bank_withdrawals";
    const today = opDay();
    const groupId = randomUUID();
    const originals = async (column: "transfer_id" | "insurer_payment_id" | "withdrawal_id") =>
      (await tx.execute<{ id: string; account_code: AccountCode; amount_cents: string }>(sql`SELECT id, account_code, amount_cents FROM financial_transactions WHERE ${sql.identifier(column)} = ${input.id}::uuid ORDER BY id`)).rows;
    const already = await tx.execute(sql`SELECT 1 FROM ${sql.identifier(table)} WHERE reverses_id = ${input.id}::uuid`);
    if (already.rows.length) throw new ApiException("ALREADY_REVERSED");
    if (input.kind === "transfer") {
      const [o] = await tx.select().from(schema.transfers).where(eq(schema.transfers.id, input.id));
      if (!o) throw new ApiException("NOT_FOUND");
      if (o.reversesId) throw new ApiException("ALREADY_REVERSED");
      await lockAccounts(tx, [o.fromAccount, o.toAccount], { holder: user.id });
      const [row] = await tx
        .insert(schema.transfers)
        .values({ isHistorical: isHistorical(),  idempotencyKey: input.idempotencyKey, requestHash: input.requestHash, fromAccount: o.toAccount, toAccount: o.fromAccount, amountCents: o.amountCents, businessDate: today, reference: o.reference, reversesId: o.id, reason: input.reason, createdBy: user.id })
        .returning();
      if (!row) throw new ApiException("INTERNAL");
      for (const t of await originals("transfer_id")) {
        await post(tx, { groupId, account: t.account_code, amountCents: -Number(t.amount_cents), kind: "reversal", businessDate: today, userId: user.id, transferId: row.id, reverses: Number(t.id), note: input.reason });
      }
    } else if (input.kind === "insurer_payment") {
      const [o] = await tx.select().from(schema.insurerPayments).where(eq(schema.insurerPayments.id, input.id));
      if (!o) throw new ApiException("NOT_FOUND");
      if (o.reversesId) throw new ApiException("ALREADY_REVERSED");
      // The reversal frees the periods it covered (owner decision 03/12/2026): same lock as paying.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`insurer-pay:${o.insurerId}`}, 7))`);
      await lockAccounts(tx, [o.accountCode], { holder: user.id });
      const [row] = await tx
        .insert(schema.insurerPayments)
        .values({ isHistorical: isHistorical(),  idempotencyKey: input.idempotencyKey, requestHash: input.requestHash, insurerId: o.insurerId, accountCode: o.accountCode, amountCents: o.amountCents, businessDate: today, reference: o.reference, note: o.note, coversMonth: o.coversMonth, reversesId: o.id, reason: input.reason, createdBy: user.id })
        .returning();
      if (!row) throw new ApiException("INTERNAL");
      for (const t of await originals("insurer_payment_id")) {
        await post(tx, { groupId, account: t.account_code, amountCents: -Number(t.amount_cents), kind: "reversal", businessDate: today, userId: user.id, insurerPaymentId: row.id, reverses: Number(t.id), note: input.reason });
      }
    } else {
      const [o] = await tx.select().from(schema.bankWithdrawals).where(eq(schema.bankWithdrawals.id, input.id));
      if (!o) throw new ApiException("NOT_FOUND");
      if (o.reversesId) throw new ApiException("ALREADY_REVERSED");
      await lockAccounts(tx, ["bank"]);
      const [row] = await tx
        .insert(schema.bankWithdrawals)
        .values({ isHistorical: isHistorical(),  idempotencyKey: input.idempotencyKey, requestHash: input.requestHash, reasonId: o.reasonId, amountCents: o.amountCents, businessDate: today, explanation: o.explanation, reference: o.reference, reversesId: o.id, reason: input.reason, createdBy: user.id })
        .returning();
      if (!row) throw new ApiException("INTERNAL");
      for (const t of await originals("withdrawal_id")) {
        await post(tx, { groupId, account: t.account_code, amountCents: -Number(t.amount_cents), kind: "reversal", businessDate: today, userId: user.id, withdrawalId: row.id, reverses: Number(t.id), note: input.reason });
      }
    }
    await this.audit.record(tx, ctx, { action: `account.reverse_${input.kind}`, entityType: input.kind, entityId: input.id, reason: input.reason });
  }

  /** The manager may allow the bank, and only the bank, to go below zero (SPEC 17.1). */
  async setBankNegative(ctx: RequestContext, user: AuthUser, allow: boolean): Promise<AccountDto[]> {
    await this.database.db.transaction(async (tx) => {
      const [bank] = await tx.select().from(schema.accounts).where(eq(schema.accounts.code, "bank")).for("update");
      if (!bank) throw new ApiException("INTERNAL");
      if (!allow && bank.balanceCents < 0) throw new ApiException("INSUFFICIENT_BALANCE");
      await tx.update(schema.accounts).set({ allowNegative: allow }).where(eq(schema.accounts.code, "bank"));
      await this.audit.record(tx, ctx, { action: "account.bank_negative", entityType: "account", entityId: "bank", before: { allow: bank.allowNegative }, after: { allow } });
    });
    this.changed();
    return this.balances(user);
  }

  // ---------------------------------------------------------------- withdrawal reasons

  async reasons(user: AuthUser): Promise<ListItemDto[]> {
    this.requireVault(user);
    const rows = await this.database.db.select().from(schema.withdrawalReasons).orderBy(schema.withdrawalReasons.createdAt);
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, archived: r.archivedAt !== null, version: r.version }));
  }

  async addReason(ctx: RequestContext, user: AuthUser, name: string): Promise<ListItemDto[]> {
    try {
      await this.database.db.transaction(async (tx) => {
        const [row] = await tx.insert(schema.withdrawalReasons).values({ name, createdBy: user.id }).returning();
        await this.audit.record(tx, ctx, { action: "withdrawal_reason.create", entityType: "withdrawal_reason", entityId: row?.id, after: { name } });
      });
    } catch (error) {
      rethrowConstraint(error);
    }
    this.changed();
    return this.reasons(user);
  }

  async archiveReason(ctx: RequestContext, user: AuthUser, id: string, version: number, archived: boolean): Promise<ListItemDto[]> {
    await this.database.db.transaction(async (tx) => {
      const [row] = await tx.select().from(schema.withdrawalReasons).where(eq(schema.withdrawalReasons.id, id)).for("update");
      if (!row) throw new ApiException("NOT_FOUND");
      if (row.version !== version) throw new ApiException("VERSION_CONFLICT");
      await tx.update(schema.withdrawalReasons).set({ archivedAt: archived ? new Date() : null, version: row.version + 1 }).where(eq(schema.withdrawalReasons.id, id));
      await this.audit.record(tx, ctx, { action: archived ? "withdrawal_reason.archive" : "withdrawal_reason.restore", entityType: "withdrawal_reason", entityId: id });
    });
    this.changed();
    return this.reasons(user);
  }
}
