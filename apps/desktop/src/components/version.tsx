import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { APP_VERSION, compareVersions, type SystemInfoDto } from "@alyassir/shared";
import { Alert } from "@alyassir/ui";
import { api } from "../lib/session";

/**
 * Yellow bar when this computer and the server carry different versions (owner decision 01/01/2027): they still
 * work together, but one of them was forgotten in the last update. The server refuses what is really too old.
 */
export function VersionBanner() {
  const { t } = useTranslation();
  const { data } = useQuery({
    queryKey: ["system-info"],
    queryFn: () => api<SystemInfoDto>("GET", "/api/system/info"),
    refetchInterval: 10 * 60_000,
  });
  if (!data) return null;
  const order = compareVersions(APP_VERSION, data.serverVersion);
  if (order === 0) return null;
  return (
    <Alert variant="warning" className="rounded-none border-x-0 border-t-0" data-testid="version-banner">
      {t(order < 0 ? "version.updateThisComputer" : "version.updateServer", { here: APP_VERSION, server: data.serverVersion })}
    </Alert>
  );
}
