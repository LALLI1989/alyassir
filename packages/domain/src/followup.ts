/**
 * Claims, reminders and WhatsApp (SPEC 18). Pure functions: no database, no clock.
 */
import { addDays } from "./dates";

/** Days to declare an accident, the accident day included (owner decision 28/10/2026). */
export const CLAIM_DECLARATION_DAYS = 5;

export interface CoveredPeriod {
  startDate: string;
  endDate: string;
  validity: "active" | "annulled" | "cancelled";
  /** Day of the cancellation (résiliation): the cover ends that day. */
  cancelledOn: string | null;
}

export type ClaimDateProblem = "accident_in_future" | "before_start" | "annulled" | "after_cover" | "late_declaration";

/** Last day the period covers: the end date, or the cancellation day; an annulled period never covered. */
export function coverEnd(p: CoveredPeriod): string | null {
  if (p.validity === "annulled") return null;
  if (p.validity === "cancelled" && p.cancelledOn) return p.cancelledOn < p.endDate ? p.cancelledOn : p.endDate;
  return p.endDate;
}

/** Last day to declare an accident: 31/12 -> 04/01. */
export function lastDeclarationDay(accidentDate: string): string {
  return addDays(accidentDate, CLAIM_DECLARATION_DAYS - 1);
}

/**
 * Owner decisions 28/10/2026: the accident happened while the policy covered it (not before the
 * start, never for an annulled policy, up to the cancellation day), and is declared within 5 days.
 */
export function claimDateProblem(p: CoveredPeriod, accidentDate: string, today: string): ClaimDateProblem | null {
  if (accidentDate > today) return "accident_in_future";
  if (p.validity === "annulled") return "annulled";
  if (accidentDate < p.startDate) return "before_start";
  const end = coverEnd(p);
  if (end === null || accidentDate > end) return "after_cover";
  if (today > lastDeclarationDay(accidentDate)) return "late_declaration";
  return null;
}

/** "Closed" and "rejected" come back only by the manager, with a reason (owner decision 28/10/2026). */
export function claimReopen(from: string, to: string): boolean {
  return (from === "closed" || from === "rejected") && from !== to;
}

/**
 * Phone kept in local form (06…, 07…, 05…, 08…) becomes the international number of wa.me (212…);
 * a number already written +XXX keeps its digits. Null when it cannot be a phone number.
 */
export function toWhatsappNumber(phone: string): string | null {
  const p = phone.replace(/[\s.()-]/g, "");
  if (/^0[5-8]\d{8}$/.test(p)) return `212${p.slice(1)}`;
  if (/^\+\d{8,15}$/.test(p)) return p.slice(1);
  if (/^00\d{8,15}$/.test(p)) return p.slice(2);
  return null;
}

/** Longest link Windows hands to the browser whole (its own limit is a little over 2 000 characters). */
const LINK_MAX = 1_900;

/**
 * The wa.me link of a message. An Arabic letter takes 6 characters in a link, so a long message does not
 * fit: the link then opens the conversation alone and the text is pasted there (owner decision 01/01/2027).
 */
export function whatsappLink(phone: string, text: string): { url: string; paste: boolean } {
  // encodeURIComponent leaves ! ' ( ) * as they are; the desktop app accepts encoded links only.
  const encoded = encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const url = `https://wa.me/${phone}?text=${encoded}`;
  return url.length <= LINK_MAX ? { url, paste: false } : { url: `https://wa.me/${phone}`, paste: true };
}

/**
 * The number an SMS goes to (owner decision 08/12/2026): a Moroccan mobile (06…, 07…, +2126…,
 * +2127…) or a foreign number, as "+…". A Moroccan landline (05…, 08…) cannot receive an SMS:
 * "landline". Null when it cannot be a phone number at all.
 */
export function toSmsNumber(phone: string): string | "landline" | null {
  const international = toWhatsappNumber(phone);
  if (!international) return null;
  if (international.startsWith("212") && !/^212[67]\d{8}$/.test(international)) return "landline";
  return `+${international}`;
}

/**
 * The phone's address as the manager types it ("192.168.1.50:8080", "http://192.168.1.50:8080/")
 * becomes "http://192.168.1.50:8080": http:// and the app's port 8080 are added when missing.
 * Null when it is not an address.
 */
export function normalizeGatewayUrl(address: string): string | null {
  const text = address.trim().replace(/\/+$/, "");
  if (!text) return null;
  const withScheme = /^[a-z]+:\/\//i.test(text) ? text : `http://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  // A port typed as the scheme's default (":80") is kept too: URL hides it.
  const port = url.port || /:(\d{1,5})$/.exec(withScheme)?.[1] || "8080";
  return `${url.protocol}//${url.hostname}:${port}`;
}

/** Fills {client}, {plate}, {end_date}, {remaining}, {policy}; unknown names are left as they are. */
export function renderTemplate(body: string, values: Record<string, string>): string {
  return body.replace(/\{([a-z_]+)\}/g, (all, name: string) => (name in values ? (values[name] ?? "") : all));
}

/** An instalment is reminded from N days before it is due until it is paid or becomes a debt. */
export function isInstalmentReminded(dueDate: string, today: string, daysBefore: number): boolean {
  return today >= addDays(dueDate, -daysBefore);
}
