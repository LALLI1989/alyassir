/**
 * The manager's corrections (owner decision 05/12/2026). The manager alone corrects any record, during
 * the historical entry and after going live, with a written reason kept in the audit log together with
 * the values before and after. Money is never rewritten: the wrong movement is reversed on its own date
 * and the right one written on the right date, both marked with the correction they belong to
 * (financial_transactions.correction_id). A closed day touched by a correction becomes "needs review"
 * (this changes SPEC 22.5, where a correction after going live was dated today).
 */
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { schema, type AccountCode } from "@alyassir/db";
import { addMonths, areInstalmentDatesValid, atLocal, businessDay, instalmentSchedule, isOperationDayAllowed, isRenewalStartAllowed } from "@alyassir/domain";
import {
  AGENCY_FIRST_DAY,
  normalizeDocumentNumber,
  type AccountDto,
  type ChangeTopic,
  type ClaimCorrectionInput,
  type ClaimDto,
  type ExpenseCorrectionInput,
  type ExpenseDto,
  type InstalmentsCorrectionInput,
  type InsurerPaymentCorrectionInput,
  type MoneyRecordDto,
  type PaymentCorrectionInput,
  type PaymentDto,
  type PolicyCorrectionInput,
  type PolicyDto,
  type PolicyFinanceDto,
  type TransferCorrectionInput,
  type VehicleDto,
  type VehicleOwnerCorrectionInput,
  type WithdrawalCorrectionInput,
} from "@alyassir/shared";
import { AuditService } from "../audit/audit.service";
import { AccountsService, COVERED } from "../cash/accounts.service";
import { ExpensesService } from "../cash/expenses.service";
import { onDay } from "../common/clock";
import type { AuthUser, RequestContext } from "../common/context";
import { requestHash, rethrowConstraint } from "../common/db-errors";
import { ApiException } from "../common/errors";
import { DatabaseService, type Tx } from "../database.service";
import { ClaimsService, PROBLEM } from "../followup/claims.service";
import { FinanceService } from "../money/finance.service";
import { lockAccounts, post } from "../money/ledger";
import { lockPeriods, lockVehicles, type PeriodRow, type PolicyRow } from "../policies/policy-core";
import { PolicyReader } from "../policies/policy-reader";
import { RealtimeService } from "../realtime/realtime.service";
import { VehiclesService } from "../vehicles/vehicles.service";

type PaymentRow = typeof schema.payments.$inferSelect;
export type MoneyKind = "transfer" | "insurer_payment" | "withdrawal";

const ALL_ACCOUNTS: AccountCode[] = ["drawer", "safe", "bank"];

/** A list of ids for `IN (...)`. */
const ids = (list: string[]): SQL => sql.join(list.map((id) => sql`${id}::uuid`), sql`, `);

/** Ledger rows of a record not reversed yet (a movement is reversed once at most). */
interface Movement {
  id: string;
  account_code: AccountCode;
  amount_cents: string;
  business_date: string;
}

@Injectable()
export class CorrectionsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(FinanceService) private readonly finance: FinanceService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(ExpensesService) private readonly expenses: ExpensesService,
    @Inject(ClaimsService) private readonly claims: ClaimsService,
    @Inject(VehiclesService) private readonly vehicles: VehiclesService,
    @Inject(PolicyReader) private readonly reader: PolicyReader,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  /**
   * One correction: one transaction, one id for the movements it writes. Inside it, and only there,
   * certificates accept their corrected date and insurer (migration 0012).
   */
  private async run(work: (tx: Tx, correction: string) => Promise<void>): Promise<void> {
    const correction = randomUUID();
    try {
      await this.database.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('alyassir.correction', 'on', true)`);
        await work(tx, correction);
      });
    } catch (error) {
      rethrowConstraint(error);
    }
  }

  private changed(...topics: ChangeTopic[]): void {
    for (const topic of topics) this.realtime.notifyAll(topic);
  }

  /** A corrected date is a day of the agency: from its first day (01/05/2026) to today. */
  private checkDay(day: string): void {
    if (!isOperationDayAllowed(day, businessDay(new Date()))) throw new ApiException("DATE_OUT_OF_RANGE");
  }

  // ---------------------------------------------------------------- policies

  /**
   * One period of a policy, any period and any status, and the policy itself: client (with its
   * vehicles), type and insurer, number, dates, duration, amount.
   */
  async policy(ctx: RequestContext, user: AuthUser, policyId: string, input: PolicyCorrectionInput): Promise<PolicyDto> {
    await this.run(async (tx) => {
      // No "oldest first" check here (assertInOrder): a correction fixes the past.
      const [policy] = await tx.select().from(schema.policies).where(eq(schema.policies.id, policyId)).for("update");
      if (!policy) throw new ApiException("NOT_FOUND");
      if (policy.version !== input.version) throw new ApiException("VERSION_CONFLICT");
      const periods = await lockPeriods(tx, policyId);
      const index = periods.findIndex((p) => p.id === input.periodId);
      const period = periods[index];
      if (!period) throw new ApiException("NOT_FOUND");
      const previous = index > 0 ? periods[index - 1] : undefined;
      const next = periods[index + 1];
      const before = {
        clientId: policy.clientId,
        insuranceTypeId: policy.insuranceTypeId,
        insurerId: policy.insurerId,
        policyNumber: policy.policyNumber,
        periodSeq: period.seq,
        startDate: period.startDate,
        endDate: period.endDate,
        coverageDurationId: period.coverageDurationId,
        totalAmountCents: period.totalAmountCents,
      };
      const changes: Partial<typeof schema.policies.$inferInsert> = {};

      // Type, and with it the insurer.
      if (input.insuranceTypeId !== policy.insuranceTypeId) {
        const [row] = await tx
          .select({ type: schema.insuranceTypes, insurer: schema.insurers })
          .from(schema.insuranceTypes)
          .innerJoin(schema.insurers, eq(schema.insurers.id, schema.insuranceTypes.insurerId))
          .where(eq(schema.insuranceTypes.id, input.insuranceTypeId));
        if (!row) throw new ApiException("NOT_FOUND");
        if (row.type.archivedAt || row.insurer.archivedAt) throw new ApiException("ARCHIVED");
        const [oldType] = await tx.select().from(schema.insuranceTypes).where(eq(schema.insuranceTypes.id, policy.insuranceTypeId));
        // The same vehicles stay: the new type must cover vehicles the same way.
        if (!oldType || oldType.requiresVehicle !== row.type.requiresVehicle || (policy.fleetId !== null && !row.type.supportsFleet)) {
          throw new ApiException("TYPE_CHANGE_NOT_ALLOWED");
        }
        changes.insuranceTypeId = row.type.id;
        if (row.insurer.id !== policy.insurerId) {
          // A payment to the old insurer covering this policy is corrected first (owner decision 05/12/2026).
          const covered = await tx.execute(sql`SELECT 1 FROM policy_periods pp WHERE pp.policy_id = ${policyId} AND ${COVERED} LIMIT 1`);
          if (covered.rows.length) throw new ApiException("INSURER_PAYMENT_COVERS");
          changes.insurerId = row.insurer.id;
          // Certificate and claim numbers must stay unique at the new insurer (unique indexes).
          await tx.update(schema.certificates).set({ insurerId: row.insurer.id }).where(eq(schema.certificates.policyId, policyId));
          await tx
            .update(schema.claims)
            .set({ insurerId: row.insurer.id, updatedAt: new Date(), updatedBy: user.id, version: sql`${schema.claims.version} + 1` })
            .where(eq(schema.claims.policyId, policyId));
        }
      }

      const number = input.policyNumber.trim().toUpperCase();
      if (number !== policy.policyNumber) {
        changes.policyNumber = number;
        changes.numberNormalized = normalizeDocumentNumber(input.policyNumber);
      }

      let moved: { policies: number; vehicles: number } | null = null;
      if (input.clientId !== policy.clientId) moved = await this.moveClient(tx, policy, input.clientId);

      // Dates and duration.
      const [duration] = await tx.select().from(schema.coverageDurations).where(eq(schema.coverageDurations.id, input.coverageDurationId));
      if (!duration) throw new ApiException("NOT_FOUND");
      const start = input.startDate;
      const end = input.endDate;
      const startAllowed = period.seq === 1 ? isOperationDayAllowed(start, businessDay(new Date())) : start >= AGENCY_FIRST_DAY;
      if (!startAllowed) throw new ApiException("DATE_OUT_OF_RANGE");
      if (previous && !isRenewalStartAllowed(previous.endDate, start)) throw new ApiException("PERIODS_OVERLAP");
      if (next && !isRenewalStartAllowed(end, next.startDate)) throw new ApiException("PERIODS_OVERLAP");
      if (start !== period.startDate) await this.moveStart(tx, period, start);
      const [plan] = await tx.select().from(schema.installmentPlans).where(eq(schema.installmentPlans.periodId, period.id));
      if (plan) {
        const dues = await tx.select({ day: schema.installments.dueDate }).from(schema.installments).where(eq(schema.installments.planId, plan.id)).orderBy(asc(schema.installments.seq));
        const days = dues.map((d) => d.day);
        if (!areInstalmentDatesValid(start, days) || days.some((d) => d > end)) throw new ApiException("INSTALMENT_DATES_INVALID");
      }

      // Amount: what is still owed follows; what was paid stays.
      if (input.totalAmountCents !== period.totalAmountCents) {
        // An annulled or cancelled period: its refund already left the accounts.
        if (period.validityStatus !== "active") throw new ApiException("AMOUNT_CLOSED_PERIOD");
        await this.reprice(tx, user, { policyId, clientId: input.clientId }, period, start, input.totalAmountCents);
      }

      await tx
        .update(schema.policyPeriods)
        .set({ startDate: start, endDate: end, coverageDurationId: duration.id, months: duration.months, totalAmountCents: input.totalAmountCents, updatedAt: new Date(), version: period.version + 1 })
        .where(eq(schema.policyPeriods.id, period.id));
      await tx.update(schema.policies).set({ ...changes, updatedAt: new Date(), version: policy.version + 1 }).where(eq(schema.policies.id, policyId));
      await this.finance.refreshStatus(tx, policyId);
      const { reason: _r, version: _v, ...after } = input;
      await this.audit.record(tx, ctx, { action: "correction.policy", entityType: "policy", entityId: policyId, before, after: { ...after, insurerId: changes.insurerId ?? policy.insurerId, moved }, reason: input.reason });
    });
    this.changed("policies", "vehicles", "clients", "payments", "claims");
    return this.reader.get(policyId);
  }

  /**
   * What was dated on the old start follows the new one: certificates, the vehicles' entry, the
   * operation that opened the period, its direct debt, and instalments still on the default schedule.
   */
  private async moveStart(tx: Tx, period: PeriodRow, start: string): Promise<void> {
    const old = period.startDate;
    const removed = await tx.execute(sql`
      SELECT 1 FROM period_vehicles WHERE period_id = ${period.id} AND from_date = ${old}::date AND removed_on IS NOT NULL AND removed_on < ${start}::date LIMIT 1`);
    if (removed.rows.length) throw new ApiException("VALIDATION", { fields: { startDate: "vehicle_removed_before" } });
    await tx.execute(sql`UPDATE certificates SET issued_on = ${start}::date WHERE period_id = ${period.id} AND issued_on = ${old}::date`);
    await tx.execute(sql`UPDATE period_vehicles SET from_date = ${start}::date WHERE period_id = ${period.id} AND from_date = ${old}::date`);
    await tx.execute(sql`
      UPDATE policy_operations SET op_date = ${start}::date
      WHERE period_id = ${period.id} AND op_date = ${old}::date AND operation_type IN ('new_issue', 'renewal', 'policy_change')`);
    await tx.execute(sql`
      UPDATE debts SET debt_date = ${start}::date, updated_at = now(), version = version + 1
      WHERE period_id = ${period.id} AND source = 'direct' AND debt_date = ${old}::date`);
    const rows = await tx.select().from(schema.installments).where(eq(schema.installments.periodId, period.id)).orderBy(asc(schema.installments.seq)).for("update");
    for (const r of rows) {
      if (r.dueDate !== addMonths(old, r.seq - 1)) continue;
      await tx.update(schema.installments).set({ dueDate: addMonths(start, r.seq - 1), updatedAt: new Date(), version: r.version + 1 }).where(eq(schema.installments.id, r.id));
    }
  }

  /**
   * A new total for a period that payments may already have touched. A plan nobody paid yet is
   * recomputed; otherwise the difference goes on the last unpaid instalment (or a new debt when all
   * are paid); without a plan, on the direct debt. Never below what was already paid.
   */
  private async reprice(tx: Tx, user: AuthUser, p: { policyId: string; clientId: string }, period: PeriodRow, start: string, total: number): Promise<void> {
    const diff = total - period.totalAmountCents;
    const [plan] = await tx.select().from(schema.installmentPlans).where(eq(schema.installmentPlans.periodId, period.id));
    if (plan) {
      const rows = await tx.select().from(schema.installments).where(eq(schema.installments.planId, plan.id)).orderBy(asc(schema.installments.seq)).for("update");
      const untouched = rows.every((r) => r.status === "pending" && r.paidCents === 0 && !r.manual && r.amountCents === r.baseCents + r.feeCents);
      if (untouched) {
        const schedule = instalmentSchedule(total, plan.count, start, plan.feePerInstalment, rows.map((r) => r.dueDate));
        for (const [i, r] of rows.entries()) {
          const x = schedule[i];
          if (!x) continue;
          await tx.update(schema.installments).set({ baseCents: x.baseCents, feeCents: x.feeCents, amountCents: x.amountCents, updatedAt: new Date(), version: r.version + 1 }).where(eq(schema.installments.id, r.id));
        }
      } else {
        const open = rows.filter((r) => r.status === "pending" || r.status === "partial").at(-1);
        if (open) {
          const amount = open.amountCents + diff;
          const base = open.baseCents + diff;
          if (amount < open.paidCents || base < 0) throw new ApiException("AMOUNT_BELOW_PAID");
          const status = open.paidCents >= amount ? "paid" : open.paidCents > 0 ? "partial" : "pending";
          await tx.update(schema.installments).set({ amountCents: amount, baseCents: base, status, updatedAt: new Date(), version: open.version + 1 }).where(eq(schema.installments.id, open.id));
        } else if (diff > 0) {
          await this.finance.newDebt(tx, { clientId: p.clientId, policyId: p.policyId, periodId: period.id, source: "price_increase", amountCents: diff, debtDate: start, userId: user.id });
        } else {
          throw new ApiException("AMOUNT_BELOW_PAID");
        }
      }
      await tx.execute(sql`UPDATE installment_plans SET premium_cents = ${total} WHERE id = ${plan.id}`);
      return;
    }
    const [debt] = await tx
      .select()
      .from(schema.debts)
      .where(and(eq(schema.debts.periodId, period.id), eq(schema.debts.source, "direct")))
      .orderBy(asc(schema.debts.createdAt))
      .limit(1)
      .for("update");
    if (debt) {
      const amount = debt.amountCents + diff;
      if (amount < debt.paidCents + debt.writtenOffCents) throw new ApiException("AMOUNT_BELOW_PAID");
      const status = amount - debt.paidCents - debt.writtenOffCents > 0 ? "open" : "paid";
      await tx.update(schema.debts).set({ amountCents: amount, status, updatedAt: new Date(), version: debt.version + 1 }).where(eq(schema.debts.id, debt.id));
    } else if (diff > 0) {
      await this.finance.newDebt(tx, { clientId: p.clientId, policyId: p.policyId, periodId: period.id, source: "direct", amountCents: diff, debtDate: start, userId: user.id });
    } else {
      throw new ApiException("AMOUNT_BELOW_PAID");
    }
  }

  /**
   * The policy belongs to another client: with the policies it replaced or that replaced it, their
   * vehicles and fleet, payments, debts, refunds, receipts and claims. Refused when one of these
   * vehicles is also on another policy of the old client.
   */
  private async moveClient(tx: Tx, policy: PolicyRow, clientId: string): Promise<{ policies: number; vehicles: number }> {
    const [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, clientId));
    if (!client) throw new ApiException("NOT_FOUND");
    if (client.archivedAt) throw new ApiException("ARCHIVED");
    const chain = (
      await tx.execute<{ id: string }>(sql`
        WITH RECURSIVE up AS (
          SELECT id, replaces_policy_id FROM policies WHERE id = ${policy.id}
          UNION SELECT p.id, p.replaces_policy_id FROM policies p JOIN up ON p.id = up.replaces_policy_id
        ), down AS (
          SELECT id FROM policies WHERE id = ${policy.id}
          UNION SELECT p.id FROM policies p JOIN down ON p.replaces_policy_id = down.id
        )
        SELECT id FROM up UNION SELECT id FROM down ORDER BY id`)
    ).rows.map((r) => r.id);
    const inChain = ids(chain);
    await tx.execute(sql`SELECT id FROM policies WHERE id IN (${inChain}) ORDER BY id FOR UPDATE`);
    const vehicleIds = (
      await tx.execute<{ id: string }>(sql`
        SELECT vehicle_id AS id FROM certificates WHERE policy_id IN (${inChain})
        UNION SELECT fv.vehicle_id FROM fleet_vehicles fv JOIN policies p ON p.fleet_id = fv.fleet_id WHERE p.id IN (${inChain})`)
    ).rows.map((r) => r.id);
    if (vehicleIds.length) {
      const shared = await tx.execute(sql`
        SELECT 1 FROM certificates c JOIN policies p ON p.id = c.policy_id
        WHERE c.vehicle_id IN (${ids(vehicleIds)}) AND p.id NOT IN (${inChain}) AND p.client_id = ${policy.clientId} LIMIT 1`);
      if (shared.rows.length) throw new ApiException("VEHICLE_SHARED");
      await lockVehicles(tx, vehicleIds);
      await tx.execute(sql`
        UPDATE vehicles SET client_id = ${clientId}, updated_at = now(), version = version + 1
        WHERE id IN (${ids(vehicleIds)}) AND client_id = ${policy.clientId}`);
    }
    await tx.execute(sql`
      UPDATE fleets SET client_id = ${clientId}, updated_at = now(), version = version + 1
      WHERE id IN (SELECT fleet_id FROM policies WHERE id IN (${inChain}) AND fleet_id IS NOT NULL)`);
    // The policy itself gets its new version with the rest of the correction.
    await tx.execute(sql`
      UPDATE policies SET client_id = ${clientId},
        responsible_client_id = CASE WHEN responsible_client_id = ${clientId} THEN NULL ELSE responsible_client_id END,
        updated_at = now(), version = CASE WHEN id = ${policy.id} THEN version ELSE version + 1 END
      WHERE id IN (${inChain})`);
    await tx.execute(sql`UPDATE payments SET client_id = ${clientId}, version = version + 1 WHERE policy_id IN (${inChain})`);
    await tx.execute(sql`UPDATE debts SET client_id = ${clientId}, updated_at = now(), version = version + 1 WHERE policy_id IN (${inChain})`);
    await tx.execute(sql`UPDATE refunds SET client_id = ${clientId} WHERE policy_id IN (${inChain})`);
    await tx.execute(sql`UPDATE claims SET client_id = ${clientId}, updated_at = now(), version = version + 1 WHERE policy_id IN (${inChain})`);
    const printed = { name: client.kind === "company" && client.companyName ? client.companyName : client.fullName, idType: client.idType, idNumber: client.idNumber };
    await tx.execute(sql`
      UPDATE receipts SET client_id = ${clientId}, snapshot = jsonb_set(snapshot, '{client}', ${JSON.stringify(printed)}::jsonb)
      WHERE policy_id IN (${inChain})`);
    return { policies: chain.length, vehicles: vehicleIds.length };
  }

  /** Unpaid instalments of a period: due dates and amounts (the fee stays); their total must not change. */
  async instalments(ctx: RequestContext, user: AuthUser, input: InstalmentsCorrectionInput): Promise<PolicyFinanceDto> {
    let policyId = "";
    await this.run(async (tx) => {
      const [peek] = await tx.select({ policyId: schema.policyPeriods.policyId }).from(schema.policyPeriods).where(eq(schema.policyPeriods.id, input.periodId));
      if (!peek) throw new ApiException("NOT_FOUND");
      policyId = peek.policyId;
      await tx.select({ id: schema.policies.id }).from(schema.policies).where(eq(schema.policies.id, policyId)).for("update");
      const [period] = await tx.select().from(schema.policyPeriods).where(eq(schema.policyPeriods.id, input.periodId)).for("update");
      if (!period) throw new ApiException("NOT_FOUND");
      const rows = await tx.select().from(schema.installments).where(eq(schema.installments.periodId, period.id)).orderBy(asc(schema.installments.seq)).for("update");
      const wanted = new Map(input.instalments.map((x) => [x.id, x]));
      if (wanted.size !== input.instalments.length || input.instalments.some((x) => !rows.some((r) => r.id === x.id))) throw new ApiException("NOT_FOUND");
      let totalBefore = 0;
      let totalAfter = 0;
      for (const r of rows) {
        const x = wanted.get(r.id);
        if (!x) continue;
        if (r.status !== "pending" && r.status !== "partial") throw new ApiException("VALIDATION", { fields: { instalments: "instalment_closed" } });
        if (x.amountCents < r.paidCents || x.amountCents < r.feeCents) throw new ApiException("AMOUNT_BELOW_PAID");
        totalBefore += r.amountCents;
        totalAfter += x.amountCents;
      }
      if (totalBefore !== totalAfter) throw new ApiException("INSTALMENT_TOTAL_MISMATCH", { differenceCents: totalAfter - totalBefore });
      const days = rows.map((r) => wanted.get(r.id)?.dueDate ?? r.dueDate);
      if (!areInstalmentDatesValid(period.startDate, days) || days.some((d) => d > period.endDate)) throw new ApiException("INSTALMENT_DATES_INVALID");
      for (const r of rows) {
        const x = wanted.get(r.id);
        if (!x) continue;
        const status = r.paidCents >= x.amountCents ? "paid" : r.paidCents > 0 ? "partial" : "pending";
        await tx
          .update(schema.installments)
          .set({ dueDate: x.dueDate, amountCents: x.amountCents, baseCents: x.amountCents - r.feeCents, manual: true, status, updatedAt: new Date(), version: r.version + 1 })
          .where(eq(schema.installments.id, r.id));
      }
      await this.finance.refreshStatus(tx, policyId);
      await this.audit.record(tx, ctx, {
        action: "correction.instalments",
        entityType: "policy",
        entityId: policyId,
        before: rows.filter((r) => wanted.has(r.id)).map((r) => ({ seq: r.seq, dueDate: r.dueDate, amountCents: r.amountCents })),
        after: rows.filter((r) => wanted.has(r.id)).map((r) => ({ seq: r.seq, dueDate: wanted.get(r.id)?.dueDate, amountCents: wanted.get(r.id)?.amountCents })),
        reason: input.reason,
      });
    });
    this.changed("policies", "payments", "clients");
    return this.finance.finance(policyId);
  }

  // ---------------------------------------------------------------- payments

  /** The policy first, then the payment (fixed order); no "oldest first" check. */
  private async lockPayment(tx: Tx, paymentId: string, version: number): Promise<PaymentRow> {
    const [peek] = await tx.select({ policyId: schema.payments.policyId }).from(schema.payments).where(eq(schema.payments.id, paymentId));
    if (!peek) throw new ApiException("NOT_FOUND");
    await tx.select({ id: schema.policies.id }).from(schema.policies).where(eq(schema.policies.id, peek.policyId)).for("update");
    const [payment] = await tx.select().from(schema.payments).where(eq(schema.payments.id, paymentId)).for("update");
    if (!payment) throw new ApiException("NOT_FOUND");
    if (payment.version !== version) throw new ApiException("VERSION_CONFLICT");
    return payment;
  }

  /** Ledger rows of a record, not reversed yet, of the given kinds. */
  private async unreversed(tx: Tx, column: "payment_id" | "expense_id", id: string, kinds: string[]): Promise<Movement[]> {
    const res = await tx.execute<Movement>(sql`
      SELECT t.id, t.account_code, t.amount_cents, to_char(t.business_date, 'YYYY-MM-DD') AS business_date
      FROM financial_transactions t
      WHERE ${sql.identifier(column)} = ${id}::uuid AND t.kind IN (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
        AND NOT EXISTS (SELECT 1 FROM financial_transactions r WHERE r.reverses_transaction_id = t.id)
      ORDER BY t.id`);
    return res.rows;
  }

  /**
   * The wrong payment disappears from the money: what it paid is owed again, its cash or bank money
   * leaves on the dates it came in, it and its receipt are "cancelled" with the reason. Refused for a
   * rejected or cancelled payment, the fee of an operation, or an annulled or cancelled period.
   */
  private async undoPayment(tx: Tx, correction: string, user: AuthUser, payment: PaymentRow, reason: string): Promise<void> {
    if (payment.operationId || !["collected", "in_collection", "confirmed"].includes(payment.status)) throw new ApiException("PAYMENT_NOT_CORRECTABLE");
    const [period] = await tx.select().from(schema.policyPeriods).where(eq(schema.policyPeriods.id, payment.periodId));
    if (!period || period.validityStatus !== "active") throw new ApiException("POLICY_CLOSED");
    // Fixed order: the policy (locked), its dues, then the accounts.
    await this.finance.lockDues(tx, payment.policyId);
    const allocations = await tx.select().from(schema.paymentAllocations).where(eq(schema.paymentAllocations.paymentId, payment.id));
    for (const a of allocations) {
      if (a.installmentId) {
        const [i] = await tx.select().from(schema.installments).where(eq(schema.installments.id, a.installmentId)).for("update");
        if (!i || !["pending", "partial", "paid"].includes(i.status) || i.paidCents < a.cents) throw new ApiException("PAYMENT_NOT_CORRECTABLE");
        const paid = i.paidCents - a.cents;
        await tx
          .update(schema.installments)
          .set({ paidCents: paid, status: paid >= i.amountCents ? "paid" : paid > 0 ? "partial" : "pending", updatedAt: new Date(), version: i.version + 1 })
          .where(eq(schema.installments.id, i.id));
      } else if (a.debtId) {
        const [d] = await tx.select().from(schema.debts).where(eq(schema.debts.id, a.debtId)).for("update");
        if (!d || d.status === "written_off" || d.paidCents < a.cents) throw new ApiException("PAYMENT_NOT_CORRECTABLE");
        const paid = d.paidCents - a.cents;
        await tx
          .update(schema.debts)
          .set({ paidCents: paid, status: d.amountCents - paid - d.writtenOffCents > 0 ? "open" : "paid", updatedAt: new Date(), version: d.version + 1 })
          .where(eq(schema.debts.id, d.id));
      }
    }
    await lockAccounts(tx, ALL_ACCOUNTS);
    for (const m of await this.unreversed(tx, "payment_id", payment.id, ["payment_cash", "payment_confirmed"])) {
      await onDay(m.business_date, correction, () =>
        post(tx, { groupId: randomUUID(), account: m.account_code, amountCents: -Number(m.amount_cents), kind: "payment_reversed", businessDate: m.business_date, userId: user.id, paymentId: payment.id, reverses: Number(m.id), note: reason }),
      );
    }
    await tx
      .update(schema.payments)
      .set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: user.id, cancelReason: reason, correctionId: correction, version: payment.version + 1 })
      .where(eq(schema.payments.id, payment.id));
    if (payment.receiptId) {
      await tx.update(schema.receipts).set({ status: "cancelled", cancelReason: reason, cancelledAt: new Date(), cancelledBy: user.id }).where(eq(schema.receipts.id, payment.receiptId));
    }
  }

  private async paymentDto(paymentId: string): Promise<PaymentDto> {
    const [dto] = await this.finance.paymentDtos(this.database.db, eq(schema.payments.id, paymentId), 1);
    if (!dto) throw new ApiException("NOT_FOUND");
    return dto;
  }

  /**
   * A payment as it really was: amount, method and details, day received, and for a cheque, transfer
   * or card "in collection" or confirmed on a day. The old one is cancelled on its dates and the right
   * one recorded on its own, with a new receipt, in one step.
   */
  async payment(ctx: RequestContext, user: AuthUser, paymentId: string, input: PaymentCorrectionInput): Promise<PaymentDto> {
    let newId = "";
    await this.run(async (tx, correction) => {
      const payment = await this.lockPayment(tx, paymentId, input.version);
      this.checkDay(input.receivedOn);
      if (input.confirmedOn) this.checkDay(input.confirmedOn);
      const [cheque] = await tx.select().from(schema.chequeDetails).where(eq(schema.chequeDetails.paymentId, paymentId));
      const [transfer] = await tx.select().from(schema.transferDetails).where(eq(schema.transferDetails.paymentId, paymentId));
      await this.undoPayment(tx, correction, user, payment, input.reason);
      const [policy] = await tx.select().from(schema.policies).where(eq(schema.policies.id, payment.policyId));
      if (!policy) throw new ApiException("INTERNAL");
      const line = {
        method: input.method,
        amountCents: input.amountCents,
        cheque: input.method === "cheque" ? input.cheque : undefined,
        transfer: input.method === "transfer" ? input.transfer : undefined,
      };
      const result = await onDay(input.receivedOn, correction, () =>
        this.finance.pay(tx, user, { id: policy.id, clientId: policy.clientId, isFleet: policy.fleetId !== null }, payment.periodId, line, input.receivedOn, {
          // A correction states what was really paid: the fleet rule was checked when it was recorded.
          fleetTotalPaidNow: Number.MAX_SAFE_INTEGER,
        }),
      );
      newId = result.paymentId;
      // Received by the same person as the wrong one; marked as written by the correction.
      await tx.update(schema.payments).set({ correctionId: correction, receivedBy: payment.receivedBy }).where(eq(schema.payments.id, newId));
      const confirmedOn = input.method === "cash" ? null : input.confirmedOn;
      if (confirmedOn) {
        await onDay(confirmedOn, correction, async () => {
          await tx
            .update(schema.payments)
            .set({ status: "confirmed", confirmedAt: atLocal(confirmedOn, "12:00"), confirmedBy: user.id, version: sql`${schema.payments.version} + 1` })
            .where(eq(schema.payments.id, newId));
          await post(tx, { groupId: randomUUID(), account: "bank", amountCents: input.amountCents, kind: "payment_confirmed", businessDate: confirmedOn, userId: user.id, paymentId: newId });
        });
      }
      await this.finance.refreshStatus(tx, policy.id);
      await this.audit.record(tx, ctx, {
        action: "correction.payment",
        entityType: "payment",
        entityId: paymentId,
        before: {
          method: payment.method,
          amountCents: payment.amountCents,
          status: payment.status,
          receivedOn: payment.receivedOn,
          confirmedAt: payment.confirmedAt?.toISOString() ?? null,
          cheque: cheque ? { number: cheque.number, bank: cheque.bank, drawerName: cheque.drawerName, dueDate: cheque.dueDate } : null,
          transfer: transfer ? { reference: transfer.reference, bank: transfer.bank, transferDate: transfer.transferDate } : null,
        },
        after: { paymentId: newId, method: line.method, amountCents: line.amountCents, receivedOn: input.receivedOn, confirmedOn, cheque: line.cheque ?? null, transfer: line.transfer ?? null },
        reason: input.reason,
      });
    });
    this.changed("payments", "policies", "clients", "accounts", "drawer");
    return this.paymentDto(newId);
  }

  /** A payment that never happened: removed from the money on its own dates, whatever its method. */
  async deletePayment(ctx: RequestContext, user: AuthUser, paymentId: string, input: { version: number; reason: string }): Promise<PaymentDto> {
    await this.run(async (tx, correction) => {
      const payment = await this.lockPayment(tx, paymentId, input.version);
      await this.undoPayment(tx, correction, user, payment, input.reason);
      await this.finance.refreshStatus(tx, payment.policyId);
      await this.audit.record(tx, ctx, {
        action: "correction.payment_delete",
        entityType: "payment",
        entityId: paymentId,
        before: { method: payment.method, amountCents: payment.amountCents, status: payment.status, receivedOn: payment.receivedOn },
        after: { status: "cancelled" },
        reason: input.reason,
      });
    });
    this.changed("payments", "policies", "clients", "accounts", "drawer");
    return this.paymentDto(paymentId);
  }

  // ---------------------------------------------------------------- expenses

  /** The money of an approved expense goes back to its account on the day it left. */
  private async giveBackExpense(tx: Tx, correction: string, user: AuthUser, expenseId: string, reason: string): Promise<void> {
    for (const m of await this.unreversed(tx, "expense_id", expenseId, ["expense"])) {
      await onDay(m.business_date, correction, () =>
        post(tx, { groupId: randomUUID(), account: m.account_code, amountCents: -Number(m.amount_cents), kind: "expense_reversed", businessDate: m.business_date, userId: user.id, expenseId, reverses: Number(m.id), note: reason }),
      );
    }
  }

  /** A pending or approved expense: category, amount, date, account and note. */
  async expense(ctx: RequestContext, user: AuthUser, id: string, input: ExpenseCorrectionInput): Promise<ExpenseDto> {
    await this.run(async (tx, correction) => {
      const [row] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, id)).for("update");
      if (!row) throw new ApiException("NOT_FOUND");
      if (row.version !== input.version) throw new ApiException("VERSION_CONFLICT");
      this.checkDay(input.expenseDate);
      const [category] = await tx.select().from(schema.expenseCategories).where(eq(schema.expenseCategories.id, input.categoryId));
      if (!category) throw new ApiException("NOT_FOUND");
      const fields = { categoryId: input.categoryId, amountCents: input.amountCents, expenseDate: input.expenseDate, note: input.note, updatedAt: new Date(), version: row.version + 1 };
      if (row.status === "pending") {
        // Not approved yet: no money moved; the account is chosen when approving.
        await tx.update(schema.expenses).set(fields).where(eq(schema.expenses.id, id));
      } else if (row.status === "approved") {
        await lockAccounts(tx, ALL_ACCOUNTS);
        await this.giveBackExpense(tx, correction, user, id, input.reason);
        await onDay(input.expenseDate, correction, () =>
          post(tx, { groupId: randomUUID(), account: input.account, amountCents: -input.amountCents, kind: "expense", businessDate: input.expenseDate, userId: user.id, expenseId: id, note: input.reason }),
        );
        await tx.update(schema.expenses).set({ ...fields, accountCode: input.account }).where(eq(schema.expenses.id, id));
      } else {
        throw new ApiException("EXPENSE_NOT_ALLOWED");
      }
      await this.audit.record(tx, ctx, {
        action: "correction.expense",
        entityType: "expense",
        entityId: id,
        before: { categoryId: row.categoryId, amountCents: row.amountCents, expenseDate: row.expenseDate, account: row.accountCode, note: row.note, status: row.status },
        after: { categoryId: input.categoryId, amountCents: input.amountCents, expenseDate: input.expenseDate, account: row.status === "approved" ? input.account : null, note: input.note },
        reason: input.reason,
      });
    });
    this.changed("expenses", "accounts", "drawer");
    return this.expenses.get(this.database.db, id);
  }

  /** An expense that never happened: an approved one gives its money back on the day it left. */
  async deleteExpense(ctx: RequestContext, user: AuthUser, id: string, input: { version: number; reason: string }): Promise<ExpenseDto> {
    await this.run(async (tx, correction) => {
      const [row] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, id)).for("update");
      if (!row) throw new ApiException("NOT_FOUND");
      if (row.version !== input.version) throw new ApiException("VERSION_CONFLICT");
      if (row.status !== "pending" && row.status !== "approved") throw new ApiException("EXPENSE_NOT_ALLOWED");
      if (row.status === "approved") {
        await lockAccounts(tx, ALL_ACCOUNTS);
        await this.giveBackExpense(tx, correction, user, id, input.reason);
      }
      await tx
        .update(schema.expenses)
        .set({ status: "cancelled", cancelReason: input.reason, cancelledAt: new Date(), cancelledBy: user.id, updatedAt: new Date(), version: row.version + 1 })
        .where(eq(schema.expenses.id, id));
      await this.audit.record(tx, ctx, { action: "correction.expense_delete", entityType: "expense", entityId: id, before: { status: row.status, amountCents: row.amountCents }, after: { status: "cancelled" }, reason: input.reason });
    });
    this.changed("expenses", "accounts", "drawer");
    return this.expenses.get(this.database.db, id);
  }

  // ---------------------------------------------------------------- transfers, payments to insurers, withdrawals

  /** A transfer, a payment to an insurer or a withdrawal as it stands, to fill the correction form. */
  async moneyRecord(kind: MoneyKind, id: string): Promise<MoneyRecordDto> {
    const db = this.database.db;
    const empty = { from: null, to: null, account: null, insurerId: null, note: "", coversMonth: null, periodIds: [], periods: [], reasonId: null, explanation: "" };
    if (kind === "transfer") {
      const [o] = await db.select().from(schema.transfers).where(eq(schema.transfers.id, id));
      if (!o) throw new ApiException("NOT_FOUND");
      const [x] = await db.select({ id: schema.transfers.id }).from(schema.transfers).where(eq(schema.transfers.reversesId, id));
      return { ...empty, kind, id, amountCents: o.amountCents, businessDate: o.businessDate, reference: o.reference, from: o.fromAccount, to: o.toAccount, reversed: Boolean(x) || o.reversesId !== null };
    }
    if (kind === "insurer_payment") {
      const [o] = await db.select().from(schema.insurerPayments).where(eq(schema.insurerPayments.id, id));
      if (!o) throw new ApiException("NOT_FOUND");
      const [x] = await db.select({ id: schema.insurerPayments.id }).from(schema.insurerPayments).where(eq(schema.insurerPayments.reversesId, id));
      const periods = await this.accounts.coveredBy(id);
      return {
        ...empty,
        kind,
        id,
        amountCents: o.amountCents,
        businessDate: o.businessDate,
        reference: o.reference,
        account: o.accountCode,
        insurerId: o.insurerId,
        note: o.note,
        coversMonth: o.coversMonth ? o.coversMonth.slice(0, 7) : null,
        periodIds: periods.map((p) => p.periodId),
        periods,
        reversed: Boolean(x) || o.reversesId !== null,
      };
    }
    const [o] = await db.select().from(schema.bankWithdrawals).where(eq(schema.bankWithdrawals.id, id));
    if (!o) throw new ApiException("NOT_FOUND");
    const [x] = await db.select({ id: schema.bankWithdrawals.id }).from(schema.bankWithdrawals).where(eq(schema.bankWithdrawals.reversesId, id));
    return { ...empty, kind, id, amountCents: o.amountCents, businessDate: o.businessDate, reference: o.reference, account: "bank", reasonId: o.reasonId, explanation: o.explanation, reversed: Boolean(x) || o.reversesId !== null };
  }

  /** The original row of a money record: it must exist and not be itself a reversal. */
  private async original(tx: Tx, kind: MoneyKind, id: string): Promise<{ businessDate: string; before: Record<string, unknown>; insurerId: string | null }> {
    if (kind === "transfer") {
      const [o] = await tx.select().from(schema.transfers).where(eq(schema.transfers.id, id));
      if (!o) throw new ApiException("NOT_FOUND");
      if (o.reversesId) throw new ApiException("ALREADY_REVERSED");
      return { businessDate: o.businessDate, insurerId: null, before: { from: o.fromAccount, to: o.toAccount, amountCents: o.amountCents, businessDate: o.businessDate, reference: o.reference } };
    }
    if (kind === "insurer_payment") {
      const [o] = await tx.select().from(schema.insurerPayments).where(eq(schema.insurerPayments.id, id));
      if (!o) throw new ApiException("NOT_FOUND");
      if (o.reversesId) throw new ApiException("ALREADY_REVERSED");
      return {
        businessDate: o.businessDate,
        insurerId: o.insurerId,
        before: { insurerId: o.insurerId, account: o.accountCode, amountCents: o.amountCents, businessDate: o.businessDate, reference: o.reference, note: o.note, coversMonth: o.coversMonth },
      };
    }
    const [o] = await tx.select().from(schema.bankWithdrawals).where(eq(schema.bankWithdrawals.id, id));
    if (!o) throw new ApiException("NOT_FOUND");
    if (o.reversesId) throw new ApiException("ALREADY_REVERSED");
    return { businessDate: o.businessDate, insurerId: null, before: { reasonId: o.reasonId, amountCents: o.amountCents, businessDate: o.businessDate, explanation: o.explanation, reference: o.reference } };
  }

  /**
   * Reverse and record again, in one step: the wrong record is reversed on its own date (the reversal
   * row stays visible) and the right one recorded on its date. Both are marked "correction".
   */
  private async redo(
    ctx: RequestContext,
    user: AuthUser,
    kind: MoneyKind,
    id: string,
    input: { businessDate: string; reason: string } & Record<string, unknown>,
    insert: (tx: Tx, keys: { idempotencyKey: string; requestHash: string }) => Promise<string>,
    insurerId: string | null = null,
  ): Promise<AccountDto[]> {
    await this.run(async (tx, correction) => {
      const o = await this.original(tx, kind, id);
      this.checkDay(input.businessDate);
      // Fixed order: the insurers' payment locks (sorted), then all the accounts.
      for (const insurer of [...new Set([o.insurerId, insurerId].filter((x): x is string => x !== null))].sort()) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`insurer-pay:${insurer}`}, 7))`);
      }
      await lockAccounts(tx, ALL_ACCOUNTS);
      const hash = requestHash(`correction.${kind}`, id, input);
      await onDay(o.businessDate, correction, () => this.accounts.reverseIn(tx, ctx, user, { idempotencyKey: randomUUID(), requestHash: hash, kind, id, reason: input.reason }));
      const newId = await onDay(input.businessDate, correction, () => insert(tx, { idempotencyKey: randomUUID(), requestHash: hash }));
      const { reason: _r, ...after } = input;
      await this.audit.record(tx, ctx, { action: `correction.${kind}`, entityType: kind, entityId: id, before: o.before, after: { ...after, newId }, reason: input.reason });
    });
    this.changed("accounts", "drawer");
    return this.accounts.balances(user);
  }

  async transfer(ctx: RequestContext, user: AuthUser, id: string, input: TransferCorrectionInput): Promise<AccountDto[]> {
    return this.redo(ctx, user, "transfer", id, input, (tx, keys) =>
      this.accounts.insertTransfer(tx, ctx, user, { ...keys, from: input.from, to: input.to, amountCents: input.amountCents, reference: input.reference }),
    );
  }

  async insurerPayment(ctx: RequestContext, user: AuthUser, id: string, input: InsurerPaymentCorrectionInput): Promise<AccountDto[]> {
    return this.redo(
      ctx,
      user,
      "insurer_payment",
      id,
      input,
      (tx, keys) =>
        this.accounts.insertInsurerPayment(tx, ctx, user, {
          ...keys,
          insurerId: input.insurerId,
          account: input.account,
          amountCents: input.amountCents,
          reference: input.reference,
          note: input.note,
          coversMonth: input.coversMonth,
          periodIds: input.periodIds,
        }),
      input.insurerId,
    );
  }

  async withdrawal(ctx: RequestContext, user: AuthUser, id: string, input: WithdrawalCorrectionInput): Promise<AccountDto[]> {
    return this.redo(ctx, user, "withdrawal", id, input, (tx, keys) =>
      this.accounts.insertWithdrawal(tx, ctx, user, { ...keys, reasonId: input.reasonId, amountCents: input.amountCents, explanation: input.explanation, reference: input.reference }),
    );
  }

  // ---------------------------------------------------------------- claims and vehicles

  /** A claim: its policy and its dates. The accident must be inside the cover; a late declaration is accepted. */
  async claim(ctx: RequestContext, user: AuthUser, id: string, input: ClaimCorrectionInput): Promise<ClaimDto> {
    await this.run(async (tx) => {
      const [row] = await tx.select().from(schema.claims).where(eq(schema.claims.id, id)).for("update");
      if (!row) throw new ApiException("NOT_FOUND");
      if (row.version !== input.version) throw new ApiException("VERSION_CONFLICT");
      this.checkDay(input.accidentDate);
      this.checkDay(input.declaredOn);
      const [policy] = await tx.select().from(schema.policies).where(eq(schema.policies.id, input.policyId));
      if (!policy) throw new ApiException("NOT_FOUND");
      const { periodId, problem } = await this.claims.check(tx, policy.id, input.accidentDate, input.declaredOn);
      if (problem && problem !== "late_declaration") throw new ApiException(PROBLEM[problem]);
      await tx
        .update(schema.claims)
        .set({
          policyId: policy.id,
          periodId,
          clientId: policy.clientId,
          insurerId: policy.insurerId,
          accidentDate: input.accidentDate,
          declaredOn: input.declaredOn,
          updatedAt: new Date(),
          updatedBy: user.id,
          version: row.version + 1,
        })
        .where(eq(schema.claims.id, id));
      await this.audit.record(tx, ctx, {
        action: "correction.claim",
        entityType: "claim",
        entityId: id,
        before: { policyId: row.policyId, accidentDate: row.accidentDate, declaredOn: row.declaredOn },
        after: { policyId: policy.id, accidentDate: input.accidentDate, declaredOn: input.declaredOn },
        reason: input.reason,
      });
    });
    this.changed("claims");
    return this.claims.get(id);
  }

  /**
   * The owner of a vehicle entered under the wrong client. A vehicle already on a policy of its owner
   * moves with that policy (correction of the policy's client) instead.
   */
  async vehicleOwner(ctx: RequestContext, user: AuthUser, id: string, input: VehicleOwnerCorrectionInput): Promise<VehicleDto> {
    await this.run(async (tx) => {
      const [vehicle] = await tx.select().from(schema.vehicles).where(eq(schema.vehicles.id, id)).for("update");
      if (!vehicle) throw new ApiException("NOT_FOUND");
      if (vehicle.version !== input.version) throw new ApiException("VERSION_CONFLICT");
      if (vehicle.clientId === input.clientId) return;
      const [client] = await tx.select().from(schema.clients).where(eq(schema.clients.id, input.clientId));
      if (!client) throw new ApiException("NOT_FOUND");
      if (client.archivedAt) throw new ApiException("ARCHIVED");
      const used = await tx.execute(sql`
        SELECT 1 FROM certificates c JOIN policies p ON p.id = c.policy_id WHERE c.vehicle_id = ${id} AND p.client_id = ${vehicle.clientId}
        UNION ALL
        SELECT 1 FROM fleet_vehicles fv JOIN fleets f ON f.id = fv.fleet_id WHERE fv.vehicle_id = ${id} AND f.client_id = ${vehicle.clientId}
        LIMIT 1`);
      if (used.rows.length) throw new ApiException("VEHICLE_HAS_POLICIES");
      await tx.update(schema.vehicles).set({ clientId: input.clientId, updatedAt: new Date(), version: vehicle.version + 1 }).where(eq(schema.vehicles.id, id));
      await this.audit.record(tx, ctx, { action: "correction.vehicle_owner", entityType: "vehicle", entityId: id, before: { clientId: vehicle.clientId }, after: { clientId: input.clientId }, reason: input.reason }, user.id);
    });
    this.changed("vehicles", "clients");
    return this.vehicles.get(id);
  }
}
