/**
 * The manager's corrections (owner decision 05/12/2026): the manager alone corrects any record, with
 * a written reason. Money is never rewritten: the server reverses the wrong movement on its own date
 * and writes the right one on the right date. Checked here and again on the server.
 */
import { z } from "zod";
import { MAX_AMOUNT_CENTS, isIsoDate } from "./insurance";
import { PAYMENT_METHODS } from "./payments";
import { ACCOUNT_CODES, monthSchema, type RemittanceCandidateDto } from "./cash";

const trimmed = (max: number) => z.string().trim().max(max, "too_long");
const requiredText = (max: number) => trimmed(max).min(1, "required");
const uuid = z.string().uuid("invalid_id");
const version = z.number().int().min(1);
const isoDate = z.string().refine(isIsoDate, "date_format");
const amount = z.number({ invalid_type_error: "amount_format" }).int("amount_format").min(1, "amount_positive").max(MAX_AMOUNT_CENTS, "amount_too_large");
const documentNumber = requiredText(40).refine((v) => /^[\p{L}\p{N}\s/._-]+$/u.test(v), "number_format");
/** Every correction says why (kept in the audit log). */
const reason = requiredText(1000);

/** One period of a policy, and the policy itself: client, insurer (through the type), number, dates, amount. */
export const policyCorrectionSchema = z
  .object({
    version,
    periodId: uuid,
    clientId: uuid,
    insuranceTypeId: uuid,
    policyNumber: documentNumber,
    startDate: isoDate,
    endDate: isoDate,
    coverageDurationId: uuid,
    totalAmountCents: amount,
    reason,
  })
  .superRefine((v, ctx) => {
    if (v.endDate < v.startDate) ctx.addIssue({ code: "custom", message: "end_before_start", path: ["endDate"] });
  });
export type PolicyCorrectionInput = z.infer<typeof policyCorrectionSchema>;

/** Unpaid instalments of a period: new due dates and amounts (the fee stays); the total must not change. */
export const instalmentsCorrectionSchema = z.object({
  periodId: uuid,
  instalments: z.array(z.object({ id: uuid, dueDate: isoDate, amountCents: amount })).min(1).max(4),
  reason,
});
export type InstalmentsCorrectionInput = z.infer<typeof instalmentsCorrectionSchema>;

/**
 * A payment as it really was. A cheque, transfer or card is "in collection" (confirmedOn null) or
 * confirmed on a day; the old payment is cancelled on its dates and this one recorded on its own.
 */
export const paymentCorrectionSchema = z
  .object({
    version,
    method: z.enum(PAYMENT_METHODS),
    amountCents: amount,
    receivedOn: isoDate,
    cheque: z.object({ number: requiredText(40), bank: requiredText(80), drawerName: requiredText(150), dueDate: isoDate }).optional(),
    transfer: z.object({ reference: requiredText(60), bank: requiredText(80), transferDate: isoDate }).optional(),
    confirmedOn: isoDate.nullable().default(null),
    reason,
  })
  .superRefine((v, ctx) => {
    if (v.method === "cheque" && !v.cheque) ctx.addIssue({ code: "custom", message: "required", path: ["cheque"] });
    if (v.method === "transfer" && !v.transfer) ctx.addIssue({ code: "custom", message: "required", path: ["transfer"] });
    if (v.method === "cash" && v.confirmedOn !== null) ctx.addIssue({ code: "custom", message: "invalid", path: ["confirmedOn"] });
    if (v.confirmedOn !== null && v.confirmedOn < v.receivedOn) ctx.addIssue({ code: "custom", message: "before_received", path: ["confirmedOn"] });
  });
export type PaymentCorrectionInput = z.infer<typeof paymentCorrectionSchema>;

/** Removing a payment or an expense entirely: its money goes back on its own dates. */
export const deleteCorrectionSchema = z.object({ version, reason });

/** An expense (pending or approved): category, amount, date, account and note. */
export const expenseCorrectionSchema = z.object({
  version,
  categoryId: uuid,
  amountCents: amount,
  expenseDate: isoDate,
  account: z.enum(ACCOUNT_CODES),
  note: trimmed(500).default(""),
  reason,
});
export type ExpenseCorrectionInput = z.infer<typeof expenseCorrectionSchema>;

export const transferCorrectionSchema = z
  .object({ from: z.enum(ACCOUNT_CODES), to: z.enum(ACCOUNT_CODES), amountCents: amount, businessDate: isoDate, reference: trimmed(120).default(""), reason })
  .superRefine((v, ctx) => {
    if (v.from === v.to) ctx.addIssue({ code: "custom", message: "same_account", path: ["to"] });
  });
export type TransferCorrectionInput = z.infer<typeof transferCorrectionSchema>;

export const insurerPaymentCorrectionSchema = z
  .object({
    insurerId: uuid,
    account: z.enum(ACCOUNT_CODES),
    amountCents: amount,
    businessDate: isoDate,
    reference: trimmed(120).default(""),
    note: trimmed(500).default(""),
    coversMonth: monthSchema,
    periodIds: z.array(uuid).max(5000, "too_long").default([]),
    reason,
  })
  .superRefine((v, ctx) => {
    if (new Set(v.periodIds).size !== v.periodIds.length) ctx.addIssue({ code: "custom", message: "period_twice", path: ["periodIds"] });
  });
export type InsurerPaymentCorrectionInput = z.infer<typeof insurerPaymentCorrectionSchema>;

export const withdrawalCorrectionSchema = z.object({
  reasonId: uuid,
  amountCents: amount,
  businessDate: isoDate,
  explanation: requiredText(1000),
  reference: trimmed(120).default(""),
  reason,
});
export type WithdrawalCorrectionInput = z.infer<typeof withdrawalCorrectionSchema>;

/** A claim: its policy and its dates (the other fields are edited as usual). */
export const claimCorrectionSchema = z
  .object({ version, policyId: uuid, accidentDate: isoDate, declaredOn: isoDate, reason })
  .superRefine((v, ctx) => {
    if (v.declaredOn < v.accidentDate) ctx.addIssue({ code: "custom", message: "before_accident", path: ["declaredOn"] });
  });
export type ClaimCorrectionInput = z.infer<typeof claimCorrectionSchema>;

/** The owner of a vehicle entered under the wrong client. */
export const vehicleOwnerCorrectionSchema = z.object({ version, clientId: uuid, reason });
export type VehicleOwnerCorrectionInput = z.infer<typeof vehicleOwnerCorrectionSchema>;

/** A transfer, a payment to an insurer or a bank withdrawal as it stands, to fill the correction form. */
export interface MoneyRecordDto {
  kind: "transfer" | "insurer_payment" | "withdrawal";
  id: string;
  amountCents: number;
  businessDate: string;
  reference: string;
  from: (typeof ACCOUNT_CODES)[number] | null;
  to: (typeof ACCOUNT_CODES)[number] | null;
  account: (typeof ACCOUNT_CODES)[number] | null;
  insurerId: string | null;
  note: string;
  coversMonth: string | null;
  periodIds: string[];
  /** The policy periods a payment to an insurer covers, shown checked in the form. */
  periods: RemittanceCandidateDto[];
  reasonId: string | null;
  explanation: string;
  reversed: boolean;
}
