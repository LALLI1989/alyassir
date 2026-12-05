/**
 * The manager's corrections (owner decision 05/12/2026): one window per kind of record. The manager
 * alone sees the buttons; the server checks again. Every correction asks for a written reason; money
 * is corrected on its own dates by the server (the wrong movement reversed, the right one written).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ACCOUNT_CODES,
  formatCents,
  type AccountCodeDto,
  type ClaimDto,
  type ClientFileDto,
  type ExpenseDto,
  type InstalmentDto,
  type ListItemDto,
  type MoneyRecordDto,
  type PaymentDto,
  type PeriodDto,
  type PolicyDto,
  type RemittanceCandidateDto,
  type VehicleDto,
} from "@alyassir/shared";
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  NativeSelect,
  Textarea,
} from "@alyassir/ui";
import { asClientError } from "../adapters";
import { ErrorMessage, fieldsOf, useFieldError } from "../lib/errors";
import { dayOf } from "../lib/format";
import { api } from "../lib/session";
import { clientDisplayName } from "../screens/Clients";
import { useCategories, useListName } from "../screens/Expenses";
import { ClientPicker } from "../screens/Policies";
import { Field } from "./common";
import { PaymentLineFields, emptyLine, toLine, type LineDraft } from "./finance";
import { Code, Money, MoneyInput, formatDay, useCatalog } from "./insurance";

/** Everything a correction may change on screen. */
const REFRESH = ["policy", "policies", "finance", "client", "clients", "payments", "debts", "drawer", "accounts", "movements", "expenses", "claims", "vehicles", "remittance", "remittanceCandidates", "reminders"];

function useRefresh(): () => Promise<void> {
  const queries = useQueryClient();
  return async () => {
    await Promise.all(REFRESH.map((k) => queries.invalidateQueries({ queryKey: [k] })));
  };
}

/** The mark of a record written or cancelled by a correction. */
export function CorrectionBadge() {
  const { t } = useTranslation();
  return <Badge variant="outline" data-testid="correction-mark">{t("corrections.mark")}</Badge>;
}

/** What the manager is correcting, from any screen. */
export type CorrectionTarget =
  | { kind: "policy"; policy: PolicyDto; period: PeriodDto }
  | { kind: "instalments"; periodId: string; instalments: InstalmentDto[] }
  | { kind: "payment"; payment: PaymentDto }
  | { kind: "deletePayment"; payment: PaymentDto }
  | { kind: "expense"; expense: ExpenseDto }
  | { kind: "deleteExpense"; expense: ExpenseDto }
  | { kind: "money"; money: MoneyKind; id: string }
  | { kind: "claim"; claim: ClaimDto }
  | { kind: "vehicle"; vehicle: VehicleDto };

/** "Correct" / "Delete" buttons of a row (shown to the manager only by the screens). */
export function CorrectionButton({ onClick, remove, testId }: { onClick: () => void; remove?: boolean; testId?: string }) {
  const { t } = useTranslation();
  return (
    <Button size="sm" variant="outline" className={remove ? "text-destructive" : undefined} onClick={onClick} data-testid={testId}>
      {remove ? t("corrections.delete") : t("corrections.button")}
    </Button>
  );
}

/** The correction window of the record chosen on a screen. */
export function CorrectionHost({ target, onClose }: { target: CorrectionTarget | null; onClose: () => void }) {
  const { t } = useTranslation();
  const wide = target?.kind === "policy" || target?.kind === "payment" || target?.kind === "money" || target?.kind === "instalments";
  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent closeLabel={t("common.close")} wide={wide}>
        {target && <CorrectionBody target={target} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function CorrectionBody({ target, onClose }: { target: CorrectionTarget; onClose: () => void }) {
  switch (target.kind) {
    case "policy":
      return <PolicyCorrectionDialog policy={target.policy} period={target.period} onClose={onClose} />;
    case "instalments":
      return <InstalmentsCorrectionDialog periodId={target.periodId} instalments={target.instalments} onClose={onClose} />;
    case "payment":
      return <PaymentCorrectionDialog payment={target.payment} onClose={onClose} />;
    case "deletePayment":
      return <DeleteCorrectionDialog kind="payment" id={target.payment.id} version={target.payment.version} amountCents={target.payment.amountCents} onClose={onClose} />;
    case "expense":
      return <ExpenseCorrectionDialog expense={target.expense} onClose={onClose} />;
    case "deleteExpense":
      return <DeleteCorrectionDialog kind="expense" id={target.expense.id} version={target.expense.version} amountCents={target.expense.amountCents} onClose={onClose} />;
    case "money":
      return <MoneyCorrectionDialog kind={target.money} id={target.id} onClose={onClose} />;
    case "claim":
      return <ClaimCorrectionDialog claim={target.claim} onClose={onClose} />;
    case "vehicle":
      return <VehicleOwnerDialog vehicle={target.vehicle} onClose={onClose} />;
  }
}

/** Frame shared by every correction window: title, intro, the form, the reason, the buttons. */
function CorrectionForm({
  title,
  intro,
  children,
  reason,
  setReason,
  onSubmit,
  pending,
  error,
  onClose,
  destructive,
  confirmLabel,
  testId,
}: {
  title: string;
  intro: string;
  children?: ReactNode;
  reason: string;
  setReason: (v: string) => void;
  onSubmit: () => void;
  pending: boolean;
  error: ReturnType<typeof asClientError> | null;
  onClose: () => void;
  destructive?: boolean;
  confirmLabel?: string;
  testId: string;
}) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const fields = fieldsOf(error);
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }} className="grid gap-4" data-testid={testId}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{intro}</DialogDescription>
      </DialogHeader>
      {children}
      <Field id={`${testId}-reason`} label={t("corrections.reason")} hint={t("corrections.reasonHint")} error={fieldError(fields.reason)}>
        <Textarea id={`${testId}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorMessage error={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={pending || !reason.trim()}>{confirmLabel ?? t("common.confirm")}</Button>
      </DialogFooter>
    </form>
  );
}

/** A client shown by name, with a button to choose another one. */
function ClientChoice({ clientId, onChange }: { clientId: string; onChange: (id: string) => void }) {
  const { t } = useTranslation();
  const [picking, setPicking] = useState(false);
  const chosen = useQuery({ queryKey: ["client", clientId], queryFn: () => api<ClientFileDto>("GET", `/api/clients/${clientId}`) });
  return (
    <div className="grid gap-2">
      <span className="text-sm font-medium">{t("policies.client")}</span>
      {picking ? (
        <ClientPicker onPick={(id) => { onChange(id); setPicking(false); }} />
      ) : (
        <div className="flex items-center justify-between gap-2 rounded-md border p-2">
          <span dir="auto" data-testid="correction-client">{chosen.data ? clientDisplayName(chosen.data.client) : ""}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => setPicking(true)}>{t("corrections.changeClient")}</Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- policies

/** One period of a policy, and the policy itself (client, type and insurer, number, dates, amount). */
function PolicyCorrectionDialog({ policy, period, onClose }: { policy: PolicyDto; period: PeriodDto; onClose: () => void }) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const refresh = useRefresh();
  const catalog = useCatalog().data;
  const types = (catalog?.types ?? []).filter((x) => x.requiresVehicle === policy.requiresVehicle && (!policy.fleet || x.supportsFleet) && (!x.archived || x.id === policy.insuranceTypeId));
  const durations = catalog?.durations ?? [];
  const [clientId, setClientId] = useState(policy.clientId);
  const [typeId, setTypeId] = useState(policy.insuranceTypeId);
  const [number, setNumber] = useState(policy.policyNumber);
  const [start, setStart] = useState(period.startDate);
  const [end, setEnd] = useState(period.endDate);
  const [durationId, setDurationId] = useState("");
  const [amount, setAmount] = useState<number | null>(period.totalAmountCents);
  const [reason, setReason] = useState("");
  const duration = durationId || durations.find((d) => d.months === period.months)?.id || durations[0]?.id || "";
  const closed = period.validity !== "active";
  const run = useMutation({
    mutationFn: () =>
      api<PolicyDto>("POST", `/api/corrections/policies/${policy.id}`, {
        version: policy.version,
        periodId: period.id,
        clientId,
        insuranceTypeId: typeId,
        policyNumber: number,
        startDate: start,
        endDate: end,
        coverageDurationId: duration,
        totalAmountCents: amount ?? 0,
        reason,
      }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const error = run.error ? asClientError(run.error) : null;
  const fields = fieldsOf(error);
  const chosenType = types.find((x) => x.id === typeId);
  const otherInsurer = chosenType !== undefined && chosenType.insurerId !== policy.insurerId;
  return (
    <CorrectionForm
      title={t("corrections.policy.title", { seq: period.seq, number: policy.policyNumber })}
      intro={t("corrections.policy.intro")}
      reason={reason}
      setReason={setReason}
      onSubmit={() => run.mutate()}
      pending={run.isPending}
      error={error}
      onClose={onClose}
      testId="correct-policy"
    >
      <ClientChoice clientId={clientId} onChange={setClientId} />
      {clientId !== policy.clientId && <Alert variant="warning">{t("corrections.policy.clientHint")}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="corrType" label={t("policies.type")}>
          <NativeSelect id="corrType" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            {types.map((x) => <option key={x.id} value={x.id}>{`${x.insurerName} — ${x.name}`}</option>)}
          </NativeSelect>
        </Field>
        <Field id="corrNumber" label={t("policies.number")} error={fieldError(fields.policyNumber)}>
          <Input id="corrNumber" dir="ltr" value={number} onChange={(e) => setNumber(e.target.value)} />
        </Field>
        <Field id="corrStart" label={t("policies.start")} error={fieldError(fields.startDate)}>
          <Input id="corrStart" type="date" dir="ltr" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field id="corrDuration" label={t("policies.duration")}>
          <NativeSelect id="corrDuration" value={duration} onChange={(e) => setDurationId(e.target.value)}>
            {durations.map((d) => <option key={d.id} value={d.id}>{t("policies.months", { count: d.months })}</option>)}
          </NativeSelect>
        </Field>
        <Field id="corrEnd" label={t("policies.end")} error={fieldError(fields.endDate)}>
          <Input id="corrEnd" type="date" dir="ltr" value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
        <Field id="corrAmount" label={t("policies.amount")} hint={closed ? t("corrections.policy.amountClosed") : undefined} error={fieldError(fields.totalAmountCents)}>
          {closed ? <Money cents={period.totalAmountCents} /> : <MoneyInput id="corrAmount" cents={amount} onChange={setAmount} />}
        </Field>
      </div>
      {otherInsurer && <Alert variant="warning">{t("corrections.policy.insurerHint")}</Alert>}
      <p className="text-xs text-muted-foreground">{t("corrections.policy.datesHint")}</p>
    </CorrectionForm>
  );
}

/** Unpaid instalments of the current period: due dates and amounts; the total must stay the same. */
function InstalmentsCorrectionDialog({ periodId, instalments, onClose }: { periodId: string; instalments: InstalmentDto[]; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const open = instalments.filter((x) => x.status === "pending" || x.status === "partial");
  const [rows, setRows] = useState(open.map((x) => ({ id: x.id, seq: x.seq, dueDate: x.dueDate, amountCents: x.amountCents as number | null, paidCents: x.paidCents })));
  const [reason, setReason] = useState("");
  const before = open.reduce((s, x) => s + x.amountCents, 0);
  const after = rows.reduce((s, x) => s + (x.amountCents ?? 0), 0);
  const run = useMutation({
    mutationFn: () => api("POST", "/api/corrections/instalments", { periodId, instalments: rows.map((r) => ({ id: r.id, dueDate: r.dueDate, amountCents: r.amountCents ?? 0 })), reason }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const error = run.error ? asClientError(run.error) : null;
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <CorrectionForm
      title={t("corrections.instalments.title")}
      intro={t("corrections.instalments.intro")}
      reason={reason}
      setReason={setReason}
      onSubmit={() => run.mutate()}
      pending={run.isPending}
      error={error}
      onClose={onClose}
      testId="correct-instalments"
    >
      <div className="grid gap-3">
        {rows.map((r, i) => (
          <div key={r.id} className="grid items-end gap-3 sm:grid-cols-[3rem_1fr_1fr]">
            <span className="pb-2 text-sm font-medium">{r.seq}</span>
            <Field id={`instDate-${r.seq}`} label={t("finance.dueDate")}>
              <Input id={`instDate-${r.seq}`} type="date" dir="ltr" value={r.dueDate} onChange={(e) => set(i, { dueDate: e.target.value })} />
            </Field>
            <Field id={`instAmount-${r.seq}`} label={t("finance.amount")} hint={r.paidCents > 0 ? `${t("finance.paid")}: ${formatCents(r.paidCents)} ${t("money.mad")}` : undefined}>
              <MoneyInput id={`instAmount-${r.seq}`} cents={r.amountCents} onChange={(c) => set(i, { amountCents: c })} />
            </Field>
          </div>
        ))}
      </div>
      <dl className="grid gap-1 rounded-md border p-3 text-sm" data-testid="instalments-total">
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("corrections.instalments.before")}</dt><dd><Money cents={before} /></dd></div>
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("corrections.instalments.after")}</dt><dd><Money cents={after} /></dd></div>
        {after !== before && (
          <div className="flex justify-between gap-3 text-destructive"><dt>{t("corrections.instalments.difference")}</dt><dd><Money cents={after - before} /></dd></div>
        )}
      </dl>
    </CorrectionForm>
  );
}

// ---------------------------------------------------------------- payments

function lineOf(p: PaymentDto): LineDraft {
  return {
    ...emptyLine(p.method),
    amountCents: p.amountCents,
    chequeNumber: p.cheque?.number ?? "",
    bank: p.cheque?.bank ?? p.transfer?.bank ?? "",
    drawerName: p.cheque?.drawerName ?? "",
    dueDate: p.cheque?.dueDate ?? "",
    reference: p.transfer?.reference ?? "",
    transferDate: p.transfer?.transferDate ?? "",
  };
}

/** Payments a correction may touch: not rejected or cancelled (the fee of an operation: the server says). */
export function isCorrectable(p: PaymentDto): boolean {
  return p.status === "collected" || p.status === "in_collection" || p.status === "confirmed";
}

/**
 * A payment as it really was: amount, method and details, day received, and for a cheque, transfer or
 * card "in collection" or confirmed on a day. The old one is cancelled, the right one gets a new receipt.
 */
function PaymentCorrectionDialog({ payment, onClose }: { payment: PaymentDto; onClose: () => void }) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const refresh = useRefresh();
  const [line, setLine] = useState<LineDraft>(lineOf(payment));
  const [receivedOn, setReceivedOn] = useState(payment.receivedOn);
  const [confirmed, setConfirmed] = useState(payment.status === "confirmed");
  const [confirmedOn, setConfirmedOn] = useState(payment.confirmedAt ? dayOf(payment.confirmedAt) : payment.receivedOn);
  const [reason, setReason] = useState("");
  const run = useMutation({
    mutationFn: () =>
      api<PaymentDto>("POST", `/api/corrections/payments/${payment.id}`, {
        version: payment.version,
        ...toLine(line),
        receivedOn,
        confirmedOn: line.method !== "cash" && confirmed ? confirmedOn : null,
        reason,
      }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const error = run.error ? asClientError(run.error) : null;
  const fields = fieldsOf(error);
  return (
    <CorrectionForm
      title={t("corrections.payment.title")}
      intro={t("corrections.payment.intro")}
      reason={reason}
      setReason={setReason}
      onSubmit={() => run.mutate()}
      pending={run.isPending}
      error={error}
      onClose={onClose}
      testId="correct-payment"
    >
      <PaymentLineFields id="corrPay" value={line} onChange={setLine} error={(k) => fieldError(fields[k])} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="corrReceived" label={t("corrections.payment.receivedOn")} error={fieldError(fields.receivedOn)}>
          <Input id="corrReceived" type="date" dir="ltr" value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} />
        </Field>
        {line.method !== "cash" && (
          <div className="grid gap-2">
            <span className="text-sm font-medium">{t("corrections.payment.collection")}</span>
            <div className="flex items-center gap-2">
              <Checkbox id="corrConfirmed" checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} />
              <Label htmlFor="corrConfirmed">{t("corrections.payment.confirmed")}</Label>
            </div>
            {confirmed ? (
              <Field id="corrConfirmedOn" label={t("corrections.payment.confirmedOn")} error={fieldError(fields.confirmedOn)}>
                <Input id="corrConfirmedOn" type="date" dir="ltr" value={confirmedOn} onChange={(e) => setConfirmedOn(e.target.value)} />
              </Field>
            ) : (
              <p className="text-xs text-muted-foreground">{t("corrections.payment.inCollection")}</p>
            )}
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("corrections.moneyHint")}</p>
    </CorrectionForm>
  );
}

/** Removing a payment or an expense that never happened: its money goes back on its own dates. */
function DeleteCorrectionDialog({ kind, id, version, amountCents, onClose }: { kind: "payment" | "expense"; id: string; version: number; amountCents: number; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const [reason, setReason] = useState("");
  const run = useMutation({
    mutationFn: () => api("POST", `/api/corrections/${kind === "payment" ? "payments" : "expenses"}/${id}/delete`, { version, reason }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <CorrectionForm
      title={t(`corrections.${kind}.deleteTitle`)}
      intro={t(`corrections.${kind}.deleteIntro`)}
      reason={reason}
      setReason={setReason}
      onSubmit={() => run.mutate()}
      pending={run.isPending}
      error={run.error ? asClientError(run.error) : null}
      onClose={onClose}
      destructive
      confirmLabel={t("corrections.delete")}
      testId={`delete-${kind}`}
    >
      <div className="flex items-center justify-between rounded-md border p-3">
        <span className="text-sm text-muted-foreground">{t("finance.amount")}</span>
        <Money cents={amountCents} className="text-lg font-bold" />
      </div>
    </CorrectionForm>
  );
}

// ---------------------------------------------------------------- expenses

/** A pending or approved expense: category, amount, date, account (approved only) and note. */
function ExpenseCorrectionDialog({ expense, onClose }: { expense: ExpenseDto; onClose: () => void }) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const refresh = useRefresh();
  const categories = useCategories().data ?? [];
  const listName = useListName("categories");
  const [categoryId, setCategoryId] = useState(expense.category.id);
  const [amount, setAmount] = useState<number | null>(expense.amountCents);
  const [date, setDate] = useState(expense.expenseDate);
  const [account, setAccount] = useState<AccountCodeDto>(expense.account ?? "drawer");
  const [note, setNote] = useState(expense.note);
  const [reason, setReason] = useState("");
  const run = useMutation({
    mutationFn: () => api<ExpenseDto>("POST", `/api/corrections/expenses/${expense.id}`, { version: expense.version, categoryId, amountCents: amount ?? 0, expenseDate: date, account, note, reason }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const error = run.error ? asClientError(run.error) : null;
  const fields = fieldsOf(error);
  return (
    <CorrectionForm
      title={t("corrections.expense.title")}
      intro={t("corrections.expense.intro")}
      reason={reason}
      setReason={setReason}
      onSubmit={() => run.mutate()}
      pending={run.isPending}
      error={error}
      onClose={onClose}
      testId="correct-expense"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="corrCategory" label={t("cash.category")}>
          <NativeSelect id="corrCategory" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {categories.filter((c: ListItemDto) => !c.archived || c.id === expense.category.id).map((c) => <option key={c.id} value={c.id}>{listName(c)}</option>)}
          </NativeSelect>
        </Field>
        <Field id="corrExpAmount" label={t("finance.amount")} error={fieldError(fields.amountCents)}>
          <MoneyInput id="corrExpAmount" cents={amount} onChange={setAmount} />
        </Field>
        <Field id="corrExpDate" label={t("common.date")} error={fieldError(fields.expenseDate)}>
          <Input id="corrExpDate" type="date" dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {expense.status === "approved" && (
          <Field id="corrExpAccount" label={t("cash.payFrom")}>
            <NativeSelect id="corrExpAccount" value={account} onChange={(e) => setAccount(e.target.value as AccountCodeDto)}>
              {ACCOUNT_CODES.map((a) => <option key={a} value={a}>{t(`finance.accounts.${a}`)}</option>)}
            </NativeSelect>
          </Field>
        )}
      </div>
      <Field id="corrExpNote" label={`${t("cash.note")} ${t("common.optional")}`}>
        <Textarea id="corrExpNote" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {expense.status === "approved" && <p className="text-xs text-muted-foreground">{t("corrections.moneyHint")}</p>}
    </CorrectionForm>
  );
}

// ---------------------------------------------------------------- transfers, payments to insurers, withdrawals

export type MoneyKind = "transfer" | "insurer_payment" | "withdrawal";

/** Reverse and record again in one step, from the record as it stands. */
function MoneyCorrectionDialog({ kind, id, onClose }: { kind: MoneyKind; id: string; onClose: () => void }) {
  const record = useQuery({ queryKey: ["moneyRecord", kind, id], queryFn: () => api<MoneyRecordDto>("GET", `/api/corrections/money/${kind}/${id}`), gcTime: 0 });
  if (record.error) return <ErrorMessage error={asClientError(record.error)} />;
  if (!record.data) return null;
  return <MoneyCorrectionForm record={record.data} onClose={onClose} />;
}

function MoneyCorrectionForm({ record, onClose }: { record: MoneyRecordDto; onClose: () => void }) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const refresh = useRefresh();
  const reasonName = useListName("reasons");
  const reasons = useQuery({ queryKey: ["withdrawalReasons"], queryFn: () => api<ListItemDto[]>("GET", "/api/accounts/withdrawal-reasons"), enabled: record.kind === "withdrawal" });
  const [from, setFrom] = useState<AccountCodeDto>(record.from ?? "drawer");
  const [to, setTo] = useState<AccountCodeDto>(record.to ?? "safe");
  const [account, setAccount] = useState<AccountCodeDto>(record.account ?? "bank");
  const [amount, setAmount] = useState<number | null>(record.amountCents);
  const [date, setDate] = useState(record.businessDate);
  const [reference, setReference] = useState(record.reference);
  const [note, setNote] = useState(record.note);
  const [month, setMonth] = useState(record.coversMonth ?? record.businessDate.slice(0, 7));
  const [periodIds, setPeriodIds] = useState<string[]>(record.periodIds);
  const [reasonId, setReasonId] = useState(record.reasonId ?? "");
  const [explanation, setExplanation] = useState(record.explanation);
  const [reason, setReason] = useState("");
  // Other periods of the insurer not covered yet, up to this month (to add to the payment).
  const candidates = useQuery({
    queryKey: ["remittanceCandidates", record.insurerId, month, true],
    queryFn: () => api<RemittanceCandidateDto[]>("GET", `/api/accounts/insurer-payments/candidates?insurerId=${record.insurerId}&month=${month}&earlier=true`),
    enabled: record.kind === "insurer_payment" && Boolean(record.insurerId) && /^\d{4}-\d{2}$/.test(month),
  });
  const path = record.kind === "transfer" ? "transfers" : record.kind === "insurer_payment" ? "insurer-payments" : "withdrawals";
  const run = useMutation({
    mutationFn: () => {
      const common = { amountCents: amount ?? 0, businessDate: date, reference, reason };
      const body =
        record.kind === "transfer"
          ? { ...common, from, to }
          : record.kind === "insurer_payment"
            ? { ...common, insurerId: record.insurerId, account, note, coversMonth: month, periodIds }
            : { ...common, reasonId, explanation };
      return api("POST", `/api/corrections/${path}/${record.id}`, body);
    },
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const error = run.error ? asClientError(run.error) : null;
  const fields = fieldsOf(error);
  const periods = [...record.periods, ...(candidates.data ?? []).filter((c) => !record.periodIds.includes(c.periodId))];
  const toggle = (pid: string, on: boolean) => setPeriodIds(on ? [...periodIds, pid] : periodIds.filter((x) => x !== pid));
  return (
    <CorrectionForm
      title={t(`corrections.money.${record.kind}`)}
      intro={t("corrections.money.intro")}
      reason={reason}
      setReason={setReason}
      onSubmit={() => run.mutate()}
      pending={run.isPending}
      error={error}
      onClose={onClose}
      testId="correct-money"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {record.kind === "transfer" && (
          <>
            <Field id="corrFrom" label={t("cash.from")}>
              <NativeSelect id="corrFrom" value={from} onChange={(e) => setFrom(e.target.value as AccountCodeDto)}>
                {ACCOUNT_CODES.map((a) => <option key={a} value={a}>{t(`finance.accounts.${a}`)}</option>)}
              </NativeSelect>
            </Field>
            <Field id="corrTo" label={t("cash.to")} error={fieldError(fields.to)}>
              <NativeSelect id="corrTo" value={to} onChange={(e) => setTo(e.target.value as AccountCodeDto)}>
                {ACCOUNT_CODES.map((a) => <option key={a} value={a}>{t(`finance.accounts.${a}`)}</option>)}
              </NativeSelect>
            </Field>
          </>
        )}
        {record.kind === "insurer_payment" && (
          <Field id="corrAccount" label={t("cash.payFrom")}>
            <NativeSelect id="corrAccount" value={account} onChange={(e) => setAccount(e.target.value as AccountCodeDto)}>
              {ACCOUNT_CODES.map((a) => <option key={a} value={a}>{t(`finance.accounts.${a}`)}</option>)}
            </NativeSelect>
          </Field>
        )}
        {record.kind === "withdrawal" && (
          <Field id="corrReasonId" label={t("cash.withdrawalReason")} error={fieldError(fields.reasonId)}>
            <NativeSelect id="corrReasonId" value={reasonId} onChange={(e) => setReasonId(e.target.value)}>
              {(reasons.data ?? []).filter((r) => !r.archived || r.id === record.reasonId).map((r) => <option key={r.id} value={r.id}>{reasonName(r)}</option>)}
            </NativeSelect>
          </Field>
        )}
        <Field id="corrMoneyAmount" label={t("finance.amount")} error={fieldError(fields.amountCents)}>
          <MoneyInput id="corrMoneyAmount" cents={amount} onChange={setAmount} />
        </Field>
        <Field id="corrMoneyDate" label={t("common.date")} error={fieldError(fields.businessDate)}>
          <Input id="corrMoneyDate" type="date" dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field id="corrMoneyRef" label={`${record.kind === "insurer_payment" ? t("cash.insurerReference") : t("cash.reference")} ${t("common.optional")}`}>
          <Input id="corrMoneyRef" dir="ltr" value={reference} onChange={(e) => setReference(e.target.value)} />
        </Field>
        {record.kind === "insurer_payment" && (
          <Field id="corrMonth" label={t("cash.coversMonth")} error={fieldError(fields.coversMonth)}>
            <Input id="corrMonth" type="month" dir="ltr" value={month} onChange={(e) => setMonth(e.target.value)} />
          </Field>
        )}
      </div>
      {record.kind === "withdrawal" && (
        <Field id="corrExplanation" label={t("cash.explanation")} error={fieldError(fields.explanation)}>
          <Textarea id="corrExplanation" value={explanation} onChange={(e) => setExplanation(e.target.value)} />
        </Field>
      )}
      {record.kind === "insurer_payment" && (
        <>
          <Field id="corrIpNote" label={`${t("cash.note")} ${t("common.optional")}`}>
            <Textarea id="corrIpNote" value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="grid max-h-64 gap-1 overflow-y-auto rounded-md border p-2" data-testid="correction-periods">
            <span className="text-sm font-medium">{t("corrections.money.periods", { n: periodIds.length })}</span>
            {periods.length === 0 && <span className="text-sm text-muted-foreground">{t("common.empty")}</span>}
            {periods.map((p) => (
              <label key={p.periodId} className="flex items-center gap-2 text-sm">
                <Checkbox checked={periodIds.includes(p.periodId)} onCheckedChange={(v) => toggle(p.periodId, v === true)} />
                <Code>{p.policyNumber}</Code>
                <span dir="auto">{p.clientName}</span>
                <span className="text-muted-foreground">{formatDay(p.startDate)}</span>
                <Money cents={p.totalAmountCents} />
              </label>
            ))}
            {fields.periodIds && <p className="text-xs text-destructive">{fieldError(fields.periodIds)}</p>}
          </div>
        </>
      )}
      <p className="text-xs text-muted-foreground">{t("corrections.moneyHint")}</p>
    </CorrectionForm>
  );
}

// ---------------------------------------------------------------- claims and vehicles

/** A claim: its policy (one of the client's) and its dates. */
function ClaimCorrectionDialog({ claim, onClose }: { claim: ClaimDto; onClose: () => void }) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const refresh = useRefresh();
  const file = useQuery({ queryKey: ["client", claim.clientId], queryFn: () => api<ClientFileDto>("GET", `/api/clients/${claim.clientId}`) });
  const [policyId, setPolicyId] = useState(claim.policyId);
  const [accidentDate, setAccidentDate] = useState(claim.accidentDate);
  const [declaredOn, setDeclaredOn] = useState(claim.declaredOn);
  const [reason, setReason] = useState("");
  const run = useMutation({
    mutationFn: () => api<ClaimDto>("POST", `/api/corrections/claims/${claim.id}`, { version: claim.version, policyId, accidentDate, declaredOn, reason }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  const error = run.error ? asClientError(run.error) : null;
  const fields = fieldsOf(error);
  const policies = file.data?.policies ?? [];
  return (
    <CorrectionForm
      title={t("corrections.claim.title")}
      intro={t("corrections.claim.intro")}
      reason={reason}
      setReason={setReason}
      onSubmit={() => run.mutate()}
      pending={run.isPending}
      error={error}
      onClose={onClose}
      testId="correct-claim"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="corrClaimPolicy" label={t("policies.number")}>
          <NativeSelect id="corrClaimPolicy" value={policyId} onChange={(e) => setPolicyId(e.target.value)}>
            {!policies.some((p) => p.id === claim.policyId) && <option value={claim.policyId}>{claim.policyNumber}</option>}
            {policies.map((p) => <option key={p.id} value={p.id}>{`${p.policyNumber} — ${p.typeName}`}</option>)}
          </NativeSelect>
        </Field>
        <Field id="corrAccident" label={t("followup.accidentDate")} error={fieldError(fields.accidentDate)}>
          <Input id="corrAccident" type="date" dir="ltr" value={accidentDate} onChange={(e) => setAccidentDate(e.target.value)} />
        </Field>
        <Field id="corrDeclared" label={t("corrections.claim.declaredOn")} error={fieldError(fields.declaredOn)}>
          <Input id="corrDeclared" type="date" dir="ltr" value={declaredOn} onChange={(e) => setDeclaredOn(e.target.value)} />
        </Field>
      </div>
    </CorrectionForm>
  );
}

/** The owner of a vehicle entered under the wrong client. */
function VehicleOwnerDialog({ vehicle, onClose }: { vehicle: VehicleDto; onClose: () => void }) {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const [clientId, setClientId] = useState(vehicle.clientId);
  const [reason, setReason] = useState("");
  const run = useMutation({
    mutationFn: () => api<VehicleDto>("POST", `/api/corrections/vehicles/${vehicle.id}/owner`, { version: vehicle.version, clientId, reason }),
    onSuccess: async () => {
      await refresh();
      onClose();
    },
  });
  return (
    <CorrectionForm
      title={t("corrections.vehicle.title", { plate: vehicle.plate })}
      intro={t("corrections.vehicle.intro")}
      reason={reason}
      setReason={setReason}
      onSubmit={() => run.mutate()}
      pending={run.isPending || clientId === vehicle.clientId}
      error={run.error ? asClientError(run.error) : null}
      onClose={onClose}
      testId="correct-vehicle"
    >
      <ClientChoice clientId={clientId} onChange={setClientId} />
    </CorrectionForm>
  );
}
