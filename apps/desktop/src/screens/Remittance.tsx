import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { AccountCodeDto, AccountDto, RemittanceCandidateDto } from "@alyassir/shared";
import {
  Alert,
  Button,
  Card,
  CardContent,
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
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from "@alyassir/ui";
import { asClientError } from "../adapters";
import { Field, PageHeader } from "../components/common";
import { Code, Money, MoneyInput, ValidityBadge, formatDay, useCatalog, useOperationKey } from "../components/insurance";
import { ErrorMessage, fieldsOf, useFieldError } from "../lib/errors";
import { formatMonth, previousMonth } from "../lib/format";
import { api, useSession } from "../lib/session";
import type { Page } from "./Shell";
import { openAttr } from "../lib/windows";

interface Paid {
  insurer: string;
  month: string;
  count: number;
  amountCents: number;
}

/**
 * Settling a month with an insurer (owner decision 03/12/2026): choose the insurer and the month, tick
 * the policies being paid, then "Pay the insurer" and type the amount by hand. Follow-up only: the sum
 * of the ticked premiums is shown for information. This is the only way to record a payment to an
 * insurer; the reversal stays in the movements of the accounts.
 */
export function Remittance({ onOpen }: { onOpen: (page: Page) => void }) {
  const { t } = useTranslation();
  const insurers = (useCatalog().data?.insurers ?? []).filter((i) => !i.archived);
  const [insurerId, setInsurerId] = useState("");
  const [month, setMonth] = useState(() => previousMonth());
  const [earlier, setEarlier] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState<Paid | null>(null);
  const ready = Boolean(insurerId) && /^\d{4}-\d{2}$/.test(month);
  const list = useQuery({
    queryKey: ["remittanceCandidates", insurerId, month, earlier],
    queryFn: () =>
      api<RemittanceCandidateDto[]>("GET", `/api/accounts/insurer-payments/candidates?insurerId=${insurerId}&month=${month}&earlier=${earlier ? "true" : "false"}`),
    enabled: ready,
  });
  const rows = ready ? (list.data ?? []) : [];
  const chosen = new Set(selected);
  // Only what is still listed counts: hiding the earlier months drops their ticks.
  const picked = rows.filter((r) => chosen.has(r.periodId));
  const sum = picked.reduce((a, r) => a + r.totalAmountCents, 0);
  const needle = search.trim().toLowerCase();
  const visible = needle ? rows.filter((r) => r.policyNumber.toLowerCase().includes(needle) || r.clientName.toLowerCase().includes(needle)) : rows;
  const allVisible = visible.length > 0 && visible.every((r) => chosen.has(r.periodId));
  const toggle = (id: string, on: boolean) => setSelected((s) => (on ? [...s, id] : s.filter((x) => x !== id)));
  const toggleVisible = (on: boolean) => {
    const ids = visible.map((r) => r.periodId);
    setSelected((s) => {
      const rest = s.filter((x) => !ids.includes(x));
      return on ? [...rest, ...ids] : rest;
    });
  };
  const restart = () => {
    setSelected([]);
    setPaid(null);
  };
  const insurerName = insurers.find((i) => i.id === insurerId)?.name ?? "";

  return (
    <div className="grid gap-5">
      <PageHeader
        title={t("remittancePage.title")}
        intro={t("remittancePage.intro")}
        actions={<Button variant="outline" onClick={() => onOpen({ kind: "accounts" })} {...openAttr({ kind: "accounts" })}>{t("remittancePage.back")}</Button>}
      />
      <Card>
        <CardContent className="grid gap-4 pt-5">
          <div className="flex flex-wrap items-end gap-3">
            <Field id="rmInsurer" label={t("policies.insurer")}>
              <NativeSelect id="rmInsurer" value={insurerId} onChange={(e) => { setInsurerId(e.target.value); restart(); }}>
                <option value="" />
                {insurers.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </NativeSelect>
            </Field>
            <Field id="rmMonth" label={t("remittancePage.month")}>
              <Input id="rmMonth" type="month" dir="ltr" value={month} onChange={(e) => { setMonth(e.target.value); restart(); }} />
            </Field>
            <Field id="rmSearch" label={t("common.search")}>
              <Input id="rmSearch" dir="auto" value={search} placeholder={t("remittancePage.searchHint")} onChange={(e) => setSearch(e.target.value)} />
            </Field>
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="rmEarlier" checked={earlier} onCheckedChange={(v) => setEarlier(v === true)} />
            <Label htmlFor="rmEarlier">{t("remittancePage.earlier")}</Label>
          </div>
        </CardContent>
      </Card>

      {paid && (
        <Alert variant="success" data-testid="remittance-paid">
          <span className="inline-flex flex-wrap items-center gap-1">
            {t("remittancePage.paid", { insurer: paid.insurer, month: formatMonth(paid.month), n: paid.count })} <Money cents={paid.amountCents} />
          </span>
        </Alert>
      )}
      {!ready && <Alert>{t("remittancePage.choose")}</Alert>}
      {ready && list.error && <ErrorMessage error={asClientError(list.error)} />}
      {ready && list.data && rows.length === 0 && <Alert>{earlier ? t("remittancePage.emptyEarlier") : t("remittancePage.emptyMonth")}</Alert>}

      {rows.length > 0 && (
        <Table data-testid="remittance-list">
          <THead>
            <Tr>
              <Th className="w-10">
                <Checkbox checked={allVisible} disabled={visible.length === 0} onCheckedChange={(v) => toggleVisible(v === true)} aria-label={t("remittancePage.tickAll")} />
              </Th>
              <Th>{t("policies.number")}</Th>
              <Th>{t("policies.client")}</Th>
              <Th>{t("policies.start")}</Th>
              <Th>{t("policies.end")}</Th>
              <Th>{t("policies.amount")}</Th>
            </Tr>
          </THead>
          <TBody>
            {visible.length === 0 && (
              <Tr>
                <Td colSpan={6} className="py-8 text-center text-muted-foreground">{t("common.empty")}</Td>
              </Tr>
            )}
            {visible.map((r) => (
              <Tr key={r.periodId}>
                <Td>
                  <Checkbox checked={chosen.has(r.periodId)} onCheckedChange={(v) => toggle(r.periodId, v === true)} aria-label={`${r.policyNumber} ${r.clientName}`} />
                </Td>
                <Td>
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <Code>{r.policyNumber}</Code>
                    {r.validity !== "active" && <ValidityBadge validity={r.validity} />}
                  </span>
                </Td>
                <Td dir="auto">{r.clientName}</Td>
                <Td>{formatDay(r.startDate)}</Td>
                <Td>{formatDay(r.endDate)}</Td>
                <Td><Money cents={r.totalAmountCents} /></Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      )}

      {ready && (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 shadow-sm">
          <div className="grid gap-0.5">
            <span className="inline-flex flex-wrap items-center gap-1 font-medium" data-testid="remittance-sum">
              {t("remittancePage.ticked", { n: picked.length })} <Money cents={sum} />
            </span>
            <span className="text-xs text-muted-foreground">{t("cash.remittanceSumHint")}</span>
          </div>
          <Button onClick={() => { setPaid(null); setPaying(true); }}>{t("remittancePage.pay")}</Button>
        </div>
      )}

      <Dialog open={paying} onOpenChange={(o) => !o && setPaying(false)}>
        <DialogContent closeLabel={t("common.close")} wide>
          {paying && (
            <PayDialog
              insurerId={insurerId}
              insurerName={insurerName}
              month={month}
              rows={picked}
              onClose={() => setPaying(false)}
              onPaid={(p) => {
                setPaying(false);
                setSelected([]);
                setPaid(p);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PayDialog({ insurerId, insurerName, month, rows, onClose, onPaid }: { insurerId: string; insurerName: string; month: string; rows: RemittanceCandidateDto[]; onClose: () => void; onPaid: (p: Paid) => void }) {
  const { t } = useTranslation();
  const { isManager } = useSession();
  const fieldError = useFieldError();
  const queries = useQueryClient();
  const key = useOperationKey();
  const [amount, setAmount] = useState<number | null>(null);
  const [account, setAccount] = useState<AccountCodeDto>("bank");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const sum = rows.reduce((a, r) => a + r.totalAmountCents, 0);
  const run = useMutation({
    mutationFn: () =>
      api<AccountDto[]>("POST", "/api/accounts/insurer-payments", {
        idempotencyKey: key,
        insurerId,
        account,
        amountCents: amount,
        reference,
        note,
        coversMonth: month,
        periodIds: rows.map((r) => r.periodId),
      }),
    onSuccess: async (list) => {
      queries.setQueryData(["accounts"], list);
      await Promise.all(["movements", "drawer", "remittanceCandidates", "remittance"].map((k) => queries.invalidateQueries({ queryKey: [k] })));
      onPaid({ insurer: insurerName, month, count: rows.length, amountCents: amount ?? 0 });
    },
    // Someone else paid one of them meanwhile: show the list as it is now.
    onError: (e) => {
      if (fieldsOf(asClientError(e)).periodIds) void queries.invalidateQueries({ queryKey: ["remittanceCandidates"] });
    },
  });
  const error = run.error ? asClientError(run.error) : null;
  const fields = fieldsOf(error);
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); run.mutate(); }} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{t("remittancePage.pay")}</DialogTitle>
        <DialogDescription>{t("remittancePage.payInfo")}</DialogDescription>
      </DialogHeader>
      <dl className="grid gap-2 rounded-md border p-3 text-sm">
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("policies.insurer")}</dt><dd>{insurerName}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("cash.coversMonth")}</dt><dd dir="ltr">{formatMonth(month)}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("remittancePage.count")}</dt><dd>{rows.length}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("remittancePage.premiums")}</dt><dd><Money cents={sum} /></dd></div>
      </dl>
      {rows.length === 0 ? (
        <Alert variant="warning">{t("remittancePage.noneTicked")}</Alert>
      ) : (
        <div className="max-h-48 overflow-y-auto rounded-md border" data-testid="remittance-pay-list">
          <Table>
            <TBody>
              {rows.map((r) => (
                <Tr key={r.periodId}>
                  <Td><Code>{r.policyNumber}</Code></Td>
                  <Td dir="auto">{r.clientName}</Td>
                  <Td><Money cents={r.totalAmountCents} /></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </div>
      )}
      {fields.periodIds && <p className="text-xs text-destructive">{fieldError(fields.periodIds)}</p>}
      <Field id="rpAmount" label={t("remittancePage.amount")} hint={t("cash.remittanceSumHint")} error={fieldError(fields.amountCents)}>
        <MoneyInput id="rpAmount" cents={amount} onChange={setAmount} />
      </Field>
      {isManager && (
        <Field id="rpAccount" label={t("cash.payFrom")}>
          <NativeSelect id="rpAccount" value={account} onChange={(e) => setAccount(e.target.value as AccountCodeDto)}>
            {(["bank", "safe", "drawer"] as const).map((a) => <option key={a} value={a}>{t(`finance.accounts.${a}`)}</option>)}
          </NativeSelect>
        </Field>
      )}
      <Field id="rpReference" label={`${t("cash.insurerReference")} ${t("common.optional")}`}>
        <Input id="rpReference" dir="ltr" value={reference} onChange={(e) => setReference(e.target.value)} />
      </Field>
      <Field id="rpNote" label={`${t("cash.note")} ${t("common.optional")}`}>
        <Input id="rpNote" dir="auto" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {error && error.code !== "VALIDATION" && <ErrorMessage error={error} />}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={run.isPending}>{t("common.confirm")}</Button>
      </DialogFooter>
    </form>
  );
}
