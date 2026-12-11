import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { cn } from "@alyassir/ui";
import { api } from "../lib/session";

/** What the header shows: the receipt's frozen copy, or the settings as they are now (printed reports). */
export interface AgencyInfo {
  nameAr: string;
  nameFr: string;
  address: string;
  phone: string;
  /** Since 10/12/2026: absent from the receipts issued before. */
  email?: string;
  licenseNumber: string;
  ice?: string;
}

export type AgencyLogo = { type: string; dataBase64: string };

/** The agency's logo, read once and kept; only asked for when there is one. */
export function useAgencyLogo(enabled: boolean): AgencyLogo | undefined {
  return useQuery({
    queryKey: ["settings", "logo", "print"],
    queryFn: () => api<AgencyLogo>("GET", "/api/settings/agency/logo"),
    enabled,
  }).data;
}

/**
 * The agency's header (SPEC 14.8, 19; owner decision 10/12/2026): logo, name in the printing language,
 * address, phone and e-mail, licence number and ICE. The same on receipts and printed reports; an
 * empty value is left out.
 */
export function AgencyHeader({ agency, logo, language, className }: { agency: AgencyInfo; logo: AgencyLogo | undefined; language: "ar" | "fr"; className?: string }) {
  const { t } = useTranslation();
  const email = agency.email ?? "";
  const ice = agency.ice ?? "";
  return (
    <div className={cn("flex items-start justify-between gap-4", className)} data-testid="agency-header">
      <div className="grid gap-0.5">
        <span className="text-base font-bold">{language === "fr" ? agency.nameFr : agency.nameAr}</span>
        {agency.address && <span>{agency.address}</span>}
        {(agency.phone || email) && (
          <span>
            {agency.phone && <bdi dir="ltr">{agency.phone}</bdi>}
            {agency.phone && email && " · "}
            {email && <bdi dir="ltr">{email}</bdi>}
          </span>
        )}
        {(agency.licenseNumber || ice) && (
          <span>
            {agency.licenseNumber && t("receipt.license", { number: agency.licenseNumber })}
            {agency.licenseNumber && ice && " · "}
            {ice && t("receipt.ice", { number: ice })}
          </span>
        )}
      </div>
      {logo && <img src={`data:${logo.type};base64,${logo.dataBase64}`} alt="" className="max-h-16" />}
    </div>
  );
}
