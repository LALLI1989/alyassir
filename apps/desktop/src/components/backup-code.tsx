import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { AgencySettingsDto, BackupCodeDto, BackupCodeStateDto, BackupsDto } from "@alyassir/shared";
import { Alert, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@alyassir/ui";
import { asClientError } from "../adapters";
import { ErrorMessage } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { api } from "../lib/session";
import { Field } from "./common";

/** The page the manager keeps far from the server (A5, printed alone: index.css). */
function CodeSheet({ code }: { code: string }) {
  const { t, i18n } = useTranslation();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api<AgencySettingsDto>("GET", "/api/settings/agency") }).data;
  return (
    <div className="receipt-sheet grid gap-5">
      <p className="text-base font-bold">{settings && (i18n.language === "fr" ? settings.nameFr : settings.nameAr)}</p>
      <h1 className="text-xl font-bold">{t("backups.code.sheetTitle")}</h1>
      <p dir="ltr" className="border-t border-b py-4 text-center font-mono text-lg font-bold">{code}</p>
      <p>{t("backups.code.sheetUse")}</p>
      <p>{t("backups.code.sheetKeep")}</p>
      <p className="font-bold">{t("backups.code.warning")}</p>
      <p className="text-xs">{t("backups.code.sheetDate", { time: formatDateTime(new Date()) })}</p>
    </div>
  );
}

/**
 * One code locks every backup (owner decision 29/12/2026): make it, print it, type its last 5 digits,
 * and the backups are locked. Later: print the page again. On a server that lost it: type it back.
 */
export function BackupCodeCard({ code }: { code: BackupCodeStateDto }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [password, setPassword] = useState("");
  const [last, setLast] = useState("");
  const [typed, setTyped] = useState("");
  const [paperLost, setPaperLost] = useState(false);
  const saved = (dto: BackupsDto) => client.setQueryData(["backups"], dto);
  const show = useMutation({
    mutationFn: () => api<BackupCodeDto>("POST", "/api/backups/code", { password }),
    onSuccess: () => {
      setPassword("");
      void client.invalidateQueries({ queryKey: ["backups"] });
    },
  });
  const confirm = useMutation({
    mutationFn: () => api<BackupsDto>("POST", "/api/backups/code/confirm", { last }),
    onSuccess: (dto) => {
      saved(dto);
      setLast("");
      show.reset();
    },
  });
  const use = useMutation({
    mutationFn: () => api<BackupsDto>("POST", "/api/backups/code/use", { password, code: typed }),
    onSuccess: (dto) => {
      saved(dto);
      setPassword("");
      setTyped("");
    },
  });
  const on = (fn: () => void) => (e: FormEvent) => {
    e.preventDefault();
    fn();
  };
  const active = code.state === "active";
  const typeIt = code.state === "lost" && !paperLost && !show.data;

  return (
    <Card data-testid="backup-code">
      <CardHeader>
        <CardTitle>{t("backups.code.title")}</CardTitle>
        <CardDescription>{t("backups.code.intro")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {active ? (
          <Alert variant="success">{t("backups.code.active", { time: formatDateTime(code.since) })}</Alert>
        ) : (
          <Alert variant={code.state === "lost" ? "error" : "warning"}>{t(`backups.code.${code.state}`)}</Alert>
        )}
        {active && code.unlocked > 0 && <p className="text-sm">{t("backups.code.locking", { n: code.unlocked })}</p>}

        {show.data ? (
          <div className="grid gap-4">
            <p className="rounded-md border bg-muted p-3 text-center font-mono text-xl font-bold" dir="ltr" data-testid="backup-code-value">
              {show.data.code}
            </p>
            <p className="text-sm font-medium">{t("backups.code.printHint")}</p>
            <p className="text-sm font-medium">{t("backups.code.warning")}</p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => window.print()}>
                <Printer />
                {t("backups.code.print")}
              </Button>
              <Button variant="outline" onClick={() => show.reset()}>{t("backups.code.hide")}</Button>
            </div>
            {!show.data.active && (
              <form className="grid gap-3 border-t pt-4 sm:max-w-sm" onSubmit={on(confirm.mutate)}>
                <Field id="codeLast" label={t("backups.code.last")}>
                  <Input id="codeLast" dir="ltr" inputMode="numeric" autoComplete="off" maxLength={5} value={last} onChange={(e) => setLast(e.target.value.trim())} />
                </Field>
                {confirm.error && <ErrorMessage error={asClientError(confirm.error)} />}
                <div>
                  <Button type="submit" disabled={confirm.isPending || last.length !== 5}>{t("backups.code.confirm")}</Button>
                </div>
              </form>
            )}
            {createPortal(
              <div className="print-root" aria-hidden="true">
                <CodeSheet code={show.data.code} />
              </div>,
              document.body,
            )}
          </div>
        ) : typeIt ? (
          <form className="grid gap-3" onSubmit={on(use.mutate)}>
            <Field id="codeTyped" label={t("backups.code.typed")}>
              <Input id="codeTyped" dir="ltr" inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </Field>
            <Field id="codePassword" label={t("backups.code.password")}>
              <Input id="codePassword" type="password" dir="ltr" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            {use.error && <ErrorMessage error={asClientError(use.error)} />}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={use.isPending || !password || !typed.trim()}>{t("backups.code.use")}</Button>
              <Button type="button" variant="ghost" onClick={() => setPaperLost(true)}>{t("backups.code.lostPaper")}</Button>
            </div>
          </form>
        ) : (
          <form className="grid gap-3 sm:max-w-sm" onSubmit={on(show.mutate)}>
            {code.state === "lost" && <p className="text-sm">{t("backups.code.lostPaperHint")}</p>}
            <Field id="codePassword" label={t("backups.code.password")}>
              <Input id="codePassword" type="password" dir="ltr" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            {show.error && <ErrorMessage error={asClientError(show.error)} />}
            <div>
              <Button type="submit" variant={active ? "outline" : "default"} disabled={show.isPending || !password}>
                {t(active || code.state === "pending" ? "backups.code.showAgain" : "backups.code.create")}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
