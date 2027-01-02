import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  LOGO_MAX_BYTES,
  agencySettingsSchema,
  smsParts,
  type AgencySettingsDto,
  type ReminderSettings,
  type SmsDto,
  type SmsMode,
  type SmsResendDto,
  type SmsSettingsDto,
  type SmsSettingsInput,
  type TemplateDto,
} from "@alyassir/shared";
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Checkbox, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Label, NativeSelect, Table, TBody, Td, Textarea, Th, THead, Tr } from "@alyassir/ui";
import { asClientError, type ClientError } from "../adapters";
import { Field, PageHeader } from "../components/common";
import { SmsStateBadge } from "../components/followup";
import { ErrorMessage, fieldsOf, useFieldError } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { api } from "../lib/session";

type Form = Omit<AgencySettingsDto, "hasLogo" | "backupDir" | "version">;

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Logo({ settings }: { settings: AgencySettingsDto }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [localError, setLocalError] = useState<ClientError | null>(null);
  const logo = useQuery({
    queryKey: ["settings", "logo", settings.version],
    queryFn: () => api<{ type: string; dataBase64: string }>("GET", "/api/settings/agency/logo"),
    enabled: settings.hasLogo,
  });
  const save = useMutation({
    mutationFn: (dataBase64: string | null) => api<AgencySettingsDto>("PUT", "/api/settings/agency/logo", { version: settings.version, dataBase64 }),
    onSettled: () => client.invalidateQueries({ queryKey: ["settings"] }),
  });
  async function pick(file: File | undefined) {
    setLocalError(null);
    if (!file) return;
    // Same limits as the server, checked at once.
    if (file.size > LOGO_MAX_BYTES) return setLocalError({ code: "LOGO_TOO_LARGE" });
    if (!["image/png", "image/jpeg"].includes(file.type)) return setLocalError({ code: "LOGO_BAD_TYPE" });
    save.mutate(await readAsBase64(file));
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("settings.logo")}</CardTitle>
        <CardDescription>{t("settings.logoHint")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {settings.hasLogo && logo.data ? (
          <img src={`data:${logo.data.type};base64,${logo.data.dataBase64}`} alt={t("settings.logo")} className="max-h-32 w-fit rounded border bg-white p-2" />
        ) : (
          <p className="text-sm text-muted-foreground">{t("settings.noLogo")}</p>
        )}
        <input ref={input} type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={() => input.current?.click()} disabled={save.isPending}>{t("settings.logoChoose")}</Button>
          {settings.hasLogo && <Button type="button" variant="ghost" onClick={() => save.mutate(null)} disabled={save.isPending}>{t("settings.logoRemove")}</Button>}
        </div>
        <ErrorMessage error={localError ?? (save.error ? asClientError(save.error) : null)} />
      </CardContent>
    </Card>
  );
}

export function Settings() {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const client = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api<AgencySettingsDto>("GET", "/api/settings/agency") });
  const [form, setForm] = useState<Form | null>(null);
  const [local, setLocal] = useState<Record<string, string>>({});

  useEffect(() => {
    if (settings.data) {
      const { hasLogo: _h, backupDir: _b, version: _v, ...rest } = settings.data;
      setForm(rest);
    }
  }, [settings.data]);

  const save = useMutation({
    mutationFn: (body: Form & { version: number }) => api<AgencySettingsDto>("PUT", "/api/settings/agency", body),
    onSettled: () => client.invalidateQueries({ queryKey: ["settings"] }),
  });

  if (!settings.data || !form) return <ErrorMessage error={settings.error ? asClientError(settings.error) : null} />;
  const data = settings.data;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const body = { ...form, version: data.version };
    const parsed = agencySettingsSchema.safeParse(body);
    const errors: Record<string, string> = {};
    if (!parsed.success) for (const i of parsed.error.issues) errors[i.path.join(".")] ??= i.message;
    setLocal(errors);
    if (!Object.keys(errors).length) save.mutate(body);
  }
  const server = fieldsOf(save.error ? asClientError(save.error) : null);
  const err = (k: string) => fieldError(local[k] ?? server[k]);
  const set = (k: keyof Form) => (e: ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [k]: k === "idleTimeoutMinutes" ? Number(e.target.value) : e.target.value });

  return (
    <div className="grid max-w-2xl gap-5">
      <PageHeader title={t("settings.title")} />
      <Card>
        <CardContent className="pt-5">
          <form onSubmit={submit} className="grid gap-4">
            <Field id="nameAr" label={t("settings.nameAr")} error={err("nameAr")}><Input id="nameAr" dir="rtl" value={form.nameAr} onChange={set("nameAr")} /></Field>
            <Field id="nameFr" label={t("settings.nameFr")} error={err("nameFr")}><Input id="nameFr" dir="ltr" value={form.nameFr} onChange={set("nameFr")} /></Field>
            <Field id="address" label={t("settings.address")} error={err("address")}><Input id="address" value={form.address} onChange={set("address")} /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="phone" label={t("settings.phone")} error={err("phone")}><Input id="phone" dir="ltr" value={form.phone} onChange={set("phone")} /></Field>
              <Field id="email" label={`${t("settings.email")} ${t("common.optional")}`} error={err("email")}><Input id="email" dir="ltr" inputMode="email" value={form.email} onChange={set("email")} /></Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="licenseNumber" label={t("settings.licenseNumber")} error={err("licenseNumber")}><Input id="licenseNumber" dir="ltr" value={form.licenseNumber} onChange={set("licenseNumber")} /></Field>
              <Field id="ice" label={`${t("settings.ice")} ${t("common.optional")}`} hint={t("settings.iceHint")} error={err("ice")}><Input id="ice" dir="ltr" inputMode="numeric" value={form.ice} onChange={set("ice")} /></Field>
            </div>
            <Field id="idle" label={t("settings.idleTimeout")} hint={t("settings.idleTimeoutHint")} error={err("idleTimeoutMinutes")}>
              <Input id="idle" type="number" min={5} max={480} dir="ltr" className="w-32" value={form.idleTimeoutMinutes} onChange={set("idleTimeoutMinutes")} />
            </Field>
            <Field id="backupDir" label={t("settings.backupDir")} hint={t("settings.backupDirHint")}>
              <Input id="backupDir" dir="ltr" value={data.backupDir} readOnly disabled />
            </Field>
            {save.isSuccess && <Alert variant="success">{t("common.saved")}</Alert>}
            {save.error && asClientError(save.error).code !== "VALIDATION" && <ErrorMessage error={asClientError(save.error)} />}
            <div><Button type="submit" disabled={save.isPending}>{t("common.save")}</Button></div>
          </form>
        </CardContent>
      </Card>
      <Logo settings={data} />
      <ReminderDelays />
      <WhatsappTemplates />
      <SmsSettings />
    </div>
  );
}

/** Reminder delays (SPEC 18.2): the manager sets them. */
function ReminderDelays() {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const queries = useQueryClient();
  const current = useQuery({ queryKey: ["reminderSettings"], queryFn: () => api<ReminderSettings>("GET", "/api/reminders/settings") });
  const [form, setForm] = useState<ReminderSettings | null>(null);
  useEffect(() => {
    if (current.data && !form) setForm(current.data);
  }, [current.data, form]);
  const save = useMutation({
    mutationFn: () => api<ReminderSettings>("PUT", "/api/reminders/settings", form),
    onSuccess: async (v) => {
      queries.setQueryData(["reminderSettings"], v);
      await queries.invalidateQueries({ queryKey: ["reminders"] });
    },
  });
  const error = save.error ? asClientError(save.error) : null;
  const fields = fieldsOf(error);
  if (!form) return null;
  const keys = ["policyDays", "instalmentDays", "chequeDays", "claimDays"] as const;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("followup.delaysTitle")}</CardTitle>
        <CardDescription>{t("followup.delaysIntro")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="grid gap-4 sm:grid-cols-4">
          {keys.map((k) => (
            <Field key={k} id={`delay-${k}`} label={t(`followup.delays.${k}`)} error={fieldError(fields[k])}>
              <Input id={`delay-${k}`} type="number" dir="ltr" value={form[k]} onChange={(e) => setForm({ ...form, [k]: Number(e.target.value) })} />
            </Field>
          ))}
          <div className="sm:col-span-4 flex items-center gap-3">
            <Button type="submit" disabled={save.isPending}>{t("common.save")}</Button>
            {save.isSuccess && <span className="text-sm text-success">{t("common.saved")}</span>}
          </div>
          {error && error.code !== "VALIDATION" && <ErrorMessage error={error} />}
        </form>
      </CardContent>
    </Card>
  );
}

/** WhatsApp messages, in Arabic and French (SPEC 18.4). The server fills the values. */
function WhatsappTemplates() {
  const { t } = useTranslation();
  const list = useQuery({ queryKey: ["whatsappTemplates"], queryFn: () => api<TemplateDto[]>("GET", "/api/contacts/templates") });
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("followup.templatesTitle")}</CardTitle>
        <CardDescription>{t("followup.templatesIntro")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {(list.data ?? []).map((tpl) => <TemplateForm key={`${tpl.code}-${tpl.version}`} tpl={tpl} />)}
      </CardContent>
    </Card>
  );
}

const TEMPLATE_VARIABLES: Record<string, string> = {
  renewal: "{client} {policy} {plate} {end_date} {remaining}",
  payment: "{client} {policy} {plate} {end_date} {remaining}",
  responsible: "{responsible} {client} {policy} {remaining}",
  instalment: "{client} {policy} {amount} {due_date}",
};

type SmsForm = Omit<SmsSettingsInput, "version">;

/**
 * SMS by the agency's Android phone (owner decision 08/12/2026): its address and the app's
 * credentials, the daily sending, a test, and the latest messages. The manager alone.
 */
function SmsSettings() {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const queries = useQueryClient();
  const current = useQuery({ queryKey: ["settings", "sms"], queryFn: () => api<SmsSettingsDto>("GET", "/api/sms/settings") });
  const [form, setForm] = useState<SmsForm | null>(null);
  useEffect(() => {
    if (current.data && !form) {
      const { hasPassword: _h, hasCloudPassword: _c, version: _v, ...rest } = current.data;
      setForm({ ...rest, password: "", cloudPassword: "" });
    }
  }, [current.data, form]);
  const save = useMutation({
    mutationFn: () => api<SmsSettingsDto>("PUT", "/api/sms/settings", { ...form, version: current.data?.version }),
    onSuccess: async (v) => {
      queries.setQueryData(["settings", "sms"], v);
      setForm((f) => (f ? { ...f, gatewayAddress: v.gatewayAddress, password: "", cloudPassword: "" } : f));
      await queries.invalidateQueries({ queryKey: ["settings", "smsReady"] });
    },
  });
  const [testPhone, setTestPhone] = useState("");
  const test = useMutation({ mutationFn: () => api<SmsDto>("POST", "/api/sms/test", { phone: testPhone }) });
  const error = save.error ? asClientError(save.error) : null;
  const fields = fieldsOf(error);
  if (!form || !current.data) return null;
  const set = <K extends keyof SmsForm>(k: K, v: SmsForm[K]) => setForm({ ...form, [k]: v });
  // The test goes the saved way, once it is set up.
  const saved = current.data;
  const testable = saved.mode === "cloud" ? saved.cloudUsername !== "" && saved.hasCloudPassword : saved.gatewayAddress !== "";
  return (
    <Card data-testid="sms-settings">
      <CardHeader>
        <CardTitle>{t("sms.title")}</CardTitle>
        <CardDescription>{t("sms.intro")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id="smsMode" label={t("sms.mode")}>
              <NativeSelect id="smsMode" value={form.mode} onChange={(e) => set("mode", e.target.value as SmsMode)}>
                <option value="local">{t("sms.modes.local")}</option>
                <option value="cloud">{t("sms.modes.cloud")}</option>
              </NativeSelect>
            </Field>
          </div>
          {form.mode === "local" ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field id="smsAddress" label={t("sms.gatewayAddress")} hint={t("sms.gatewayAddressHint")} error={fieldError(fields.gatewayAddress)}>
                <Input id="smsAddress" dir="ltr" placeholder="192.168.1.50:8080" value={form.gatewayAddress} onChange={(e) => set("gatewayAddress", e.target.value)} />
              </Field>
              <Field id="smsUsername" label={t("sms.username")} error={fieldError(fields.username)}>
                <Input id="smsUsername" dir="ltr" autoComplete="off" value={form.username} onChange={(e) => set("username", e.target.value)} />
              </Field>
              <Field id="smsPassword" label={t("sms.password")} hint={current.data.hasPassword ? t("sms.passwordSaved") : undefined} error={fieldError(fields.password)}>
                <Input id="smsPassword" type="password" dir="ltr" autoComplete="new-password" value={form.password} onChange={(e) => set("password", e.target.value)} />
              </Field>
            </div>
          ) : (
            <div className="grid gap-3">
              <p className="text-sm text-muted-foreground">{t("sms.cloudHint")}</p>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field id="smsCloudUsername" label={t("sms.username")} error={fieldError(fields.cloudUsername)}>
                  <Input id="smsCloudUsername" dir="ltr" autoComplete="off" value={form.cloudUsername} onChange={(e) => set("cloudUsername", e.target.value)} />
                </Field>
                <Field id="smsCloudPassword" label={t("sms.password")} hint={current.data.hasCloudPassword ? t("sms.passwordSaved") : undefined} error={fieldError(fields.cloudPassword)}>
                  <Input id="smsCloudPassword" type="password" dir="ltr" autoComplete="new-password" value={form.cloudPassword} onChange={(e) => set("cloudPassword", e.target.value)} />
                </Field>
              </div>
              <Alert variant="warning" data-testid="sms-cloud-privacy">{t("sms.cloudPrivacy")}</Alert>
            </div>
          )}
          <div className="grid gap-3 rounded-md border p-3">
            <span className="font-medium">{t("sms.autoTitle")}</span>
            <div className="flex items-center gap-2">
              <Checkbox id="smsAuto" checked={form.autoEnabled} onCheckedChange={(v) => set("autoEnabled", v === true)} />
              <Label htmlFor="smsAuto">{t("sms.autoEnabled")}</Label>
            </div>
            <p className="text-xs text-muted-foreground">{t("sms.autoHint")}</p>
            <div className="grid gap-4 sm:grid-cols-4">
              <Field id="smsTime" label={t("sms.autoTime")} error={fieldError(fields.autoTime)}>
                <Input id="smsTime" type="time" dir="ltr" value={form.autoTime} onChange={(e) => set("autoTime", e.target.value)} />
              </Field>
              <Field id="smsRenewalDays" label={t("sms.renewalDays")} error={fieldError(fields.renewalDays)}>
                <Input id="smsRenewalDays" type="number" dir="ltr" value={form.renewalDays} onChange={(e) => set("renewalDays", Number(e.target.value))} />
              </Field>
              <Field id="smsInstalmentDays" label={t("sms.instalmentDays")} error={fieldError(fields.instalmentDays)}>
                <Input id="smsInstalmentDays" type="number" dir="ltr" value={form.instalmentDays} onChange={(e) => set("instalmentDays", Number(e.target.value))} />
              </Field>
              <Field id="smsAutoLanguage" label={t("sms.language")}>
                <NativeSelect id="smsAutoLanguage" value={form.language} onChange={(e) => set("language", e.target.value as "ar" | "fr")}>
                  <option value="ar">{t("language.ar")}</option>
                  <option value="fr">{t("language.fr")}</option>
                </NativeSelect>
              </Field>
            </div>
          </div>
          {save.isSuccess && <Alert variant="success">{t("common.saved")}</Alert>}
          {error && error.code !== "VALIDATION" && <ErrorMessage error={error} />}
          <div><Button type="submit" disabled={save.isPending}>{t("common.save")}</Button></div>
        </form>
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); test.mutate(); }} className="grid gap-3 rounded-md border p-3">
          <span className="font-medium">{t("sms.testTitle")}</span>
          <div className="flex flex-wrap items-end gap-3">
            <Field id="smsTestPhone" label={t("sms.testPhone")}>
              <Input id="smsTestPhone" dir="ltr" className="w-48" placeholder="06…" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} />
            </Field>
            <Button type="submit" variant="outline" disabled={test.isPending || !testable}>
              {t("sms.testSend")}
            </Button>
          </div>
          {test.data && (
            <Alert variant="success" data-testid="sms-test-ok">
              <span className="inline-flex flex-wrap items-center gap-2">
                {t(saved.mode === "cloud" ? "sms.testOkCloud" : "sms.testOk")}
                <SmsStateBadge state={test.data.state} error={test.data.error} />
              </span>
            </Alert>
          )}
          {test.error && <ErrorMessage error={asClientError(test.error)} />}
        </form>
        <SmsMessages />
      </CardContent>
    </Card>
  );
}

/** "Send the failed ones again": by this button only, never by itself (owner decision 01/01/2027). */
function ResendFailed() {
  const { t } = useTranslation();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const waiting = useQuery({ queryKey: ["contacts", "sms", "resendable"], queryFn: () => api<{ count: number }>("GET", "/api/sms/resendable"), refetchInterval: 30_000 });
  const run = useMutation({
    mutationFn: () => api<SmsResendDto>("POST", "/api/sms/resend-failed", {}),
    onSettled: () => queries.invalidateQueries({ queryKey: ["contacts"] }),
  });
  const count = waiting.data?.count ?? 0;
  const done = run.data;
  if (count === 0 && !open) return null;
  const close = () => {
    setOpen(false);
    run.reset();
  };
  return (
    <>
      <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => setOpen(true)}>{t("sms.resend", { count })}</Button>
      <Dialog open={open} onOpenChange={(o) => !o && !run.isPending && close()}>
        <DialogContent closeLabel={t("common.close")}>
          <div className="grid gap-3" data-testid="sms-resend">
            <DialogHeader>
              <DialogTitle>{t("sms.resendTitle")}</DialogTitle>
            </DialogHeader>
            {!done && <p className="text-sm">{t("sms.resendText", { count })}</p>}
            {done && done.sent > 0 && <Alert variant="success">{t("sms.resendDone", { sent: done.sent })}</Alert>}
            {done && done.failed > 0 && <Alert variant="warning">{t("sms.resendRefused", { failed: done.failed })}</Alert>}
            {done && done.left > 0 && <Alert variant="warning">{t("sms.resendLeft", { left: done.left })}</Alert>}
            {run.error && <ErrorMessage error={asClientError(run.error)} />}
            <DialogFooter>
              <Button variant="outline" onClick={close} disabled={run.isPending}>{t(done ? "common.close" : "common.cancel")}</Button>
              {!done && <Button onClick={() => run.mutate()} disabled={run.isPending || count === 0}>{t("sms.resend", { count })}</Button>}
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SmsMessages() {
  const { t } = useTranslation();
  const list = useQuery({ queryKey: ["contacts", "sms"], queryFn: () => api<SmsDto[]>("GET", "/api/sms"), refetchInterval: 30_000 });
  return (
    <div className="grid gap-2">
      <span className="font-medium">{t("sms.recent")}</span>
      <ResendFailed />
      <Table data-testid="sms-messages">
        <THead>
          <Tr>
            <Th>{t("common.date")}</Th>
            <Th>{t("policies.client")}</Th>
            <Th>{t("sms.phone")}</Th>
            <Th>{t("sms.origin")}</Th>
            <Th>{t("common.status")}</Th>
            <Th>{t("sms.parts")}</Th>
          </Tr>
        </THead>
        <TBody>
          {list.data?.length === 0 && (
            <Tr>
              <Td colSpan={6} className="text-center text-muted-foreground">{t("common.empty")}</Td>
            </Tr>
          )}
          {list.data?.map((m) => (
            <Tr key={m.id}>
              <Td>{formatDateTime(m.createdAt)}</Td>
              <Td dir="auto">
                <div className="grid">
                  <span>{m.clientName ?? "—"}</span>
                  {m.policyNumber && <span className="text-xs text-muted-foreground">{m.policyNumber}</span>}
                </div>
              </Td>
              <Td><bdi dir="ltr">{m.phone}</bdi></Td>
              <Td>
                <div className="grid">
                  <span>{t(`sms.origins.${m.origin}`)}</span>
                  {m.createdByName && <span className="text-xs text-muted-foreground">{m.createdByName}</span>}
                </div>
              </Td>
              <Td>
                <div className="grid gap-1">
                  <SmsStateBadge state={m.state} error={m.error} />
                  {m.resent && <Badge variant="outline">{t("sms.resent")}</Badge>}
                  {m.error && <span className="text-xs text-destructive" dir="auto">{m.error}</span>}
                </div>
              </Td>
              <Td>{m.parts}</Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function TemplateForm({ tpl }: { tpl: TemplateDto }) {
  const { t } = useTranslation();
  const fieldError = useFieldError();
  const queries = useQueryClient();
  const [bodyAr, setBodyAr] = useState(tpl.bodyAr);
  const [bodyFr, setBodyFr] = useState(tpl.bodyFr);
  const save = useMutation({
    mutationFn: () => api<TemplateDto[]>("PUT", `/api/contacts/templates/${tpl.code}`, { version: tpl.version, bodyAr, bodyFr }),
    onSuccess: (l) => queries.setQueryData(["whatsappTemplates"], l),
  });
  const error = save.error ? asClientError(save.error) : null;
  const fields = fieldsOf(error);
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }} className="grid gap-3 rounded-md border p-3">
      <span className="font-medium">{t(`followup.templates.${tpl.code}`, { defaultValue: tpl.code })}</span>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`tpl-ar-${tpl.code}`} label={t("language.ar")} error={fieldError(fields.bodyAr)}>
          <Textarea id={`tpl-ar-${tpl.code}`} dir="rtl" rows={4} value={bodyAr} onChange={(e) => setBodyAr(e.target.value)} />
        </Field>
        <Field id={`tpl-fr-${tpl.code}`} label={t("language.fr")} error={fieldError(fields.bodyFr)}>
          <Textarea id={`tpl-fr-${tpl.code}`} dir="ltr" rows={4} value={bodyFr} onChange={(e) => setBodyFr(e.target.value)} />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">
        <bdi dir="ltr">{TEMPLATE_VARIABLES[tpl.code] ?? TEMPLATE_VARIABLES.renewal}</bdi> — {t(tpl.code === "instalment" ? "followup.templateVariablesInstalment" : "followup.templateVariables")}
      </p>
      <p className="text-xs text-muted-foreground" data-testid={`sms-parts-${tpl.code}`}>{t("followup.smsPartsTemplate", { ar: smsParts(bodyAr), fr: smsParts(bodyFr) })}</p>
      {error && error.code !== "VALIDATION" && <ErrorMessage error={error} />}
      <div>
        <Button type="submit" size="sm" disabled={save.isPending}>{t("common.save")}</Button>
      </div>
    </form>
  );
}
