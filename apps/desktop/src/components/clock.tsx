import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { ClockDto } from "@alyassir/shared";
import { Alert, Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Label } from "@alyassir/ui";
import { asClientError } from "../adapters";
import { ErrorMessage } from "../lib/errors";
import { formatDateTime } from "../lib/format";
import { api, useSession } from "../lib/session";

/** The clock of the server computer (owner decision 28/12/2026), looked at again every minute. */
export function useClock() {
  return useQuery({ queryKey: ["clock"], queryFn: () => api<ClockDto>("GET", "/api/system/clock"), refetchInterval: 60_000 });
}

function ConfirmClock({ state, onClose }: { state: ClockDto; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [password, setPassword] = useState("");
  const confirm = useMutation({
    mutationFn: () => api<ClockDto>("POST", "/api/system/clock/confirm", { password }),
    onSuccess: (next) => {
      client.setQueryData(["clock"], next);
      void client.invalidateQueries();
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    confirm.mutate();
  };
  return (
    <form className="grid gap-3" onSubmit={submit} data-testid="clock-dialog">
      <DialogHeader>
        <DialogTitle>{t("clock.confirmTitle")}</DialogTitle>
      </DialogHeader>
      <p className="text-sm">{t("clock.confirmText")}</p>
      <p className="text-lg font-bold" dir="ltr">{formatDateTime(state.serverTime)}</p>
      <div className="grid gap-1">
        <Label htmlFor="clockPassword">{t("clock.password")}</Label>
        <Input id="clockPassword" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      {confirm.error && <ErrorMessage error={asClientError(confirm.error)} />}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={confirm.isPending}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={confirm.isPending || !password}>{t("clock.confirmYes")}</Button>
      </DialogFooter>
    </form>
  );
}

/** Red bar on every computer while the server's clock is doubtful: reading works, recording does not. */
export function ClockBanner({ state }: { state: ClockDto }) {
  const { t } = useTranslation();
  const { isManager } = useSession();
  const [open, setOpen] = useState(false);
  if (!state.doubtful || !state.reason) return null;
  return (
    <>
      <Alert variant="error" className="flex flex-wrap items-center justify-between gap-3 rounded-none border-x-0 border-t-0" data-testid="clock-banner">
        <span className="grid gap-1">
          <strong>{t(`clock.reasons.${state.reason}`)}</strong>
          <span>{t("clock.shows", { time: formatDateTime(state.serverTime) })}</span>
          <span>{t(isManager ? "clock.manager" : "clock.employee")}</span>
        </span>
        {isManager && (
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
            {t("clock.confirm")}
          </Button>
        )}
      </Alert>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent closeLabel={t("common.close")}>{open && <ConfirmClock state={state} onClose={() => setOpen(false)} />}</DialogContent>
      </Dialog>
    </>
  );
}
