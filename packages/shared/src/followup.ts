/**
 * Claims, reminders, contact log and WhatsApp (Phase 5, SPEC 18). Checked here and on the server.
 */
import { z } from "zod";
import { MAX_AMOUNT_CENTS, isIsoDate } from "./insurance";

export const CLAIM_STATUSES = ["declared", "expertise", "processing", "closed", "rejected"] as const;
export type ClaimStatusCode = (typeof CLAIM_STATUSES)[number];
export const CONTACT_KINDS = ["called", "no_answer", "promise", "note"] as const;
/**
 * "responsible": a reminder to the client who answers for another client's debt (03/12/2026).
 * "instalment": one instalment, its amount and its day (08/12/2026, also sent by SMS every day).
 */
export const TEMPLATE_CODES = ["renewal", "payment", "responsible", "instalment"] as const;

const trimmed = (max: number) => z.string().trim().max(max, "too_long");
const requiredText = (max: number) => trimmed(max).min(1, "required");
const uuid = z.string().uuid("invalid_id");
const version = z.number().int().min(1);
const isoDate = z.string().refine(isIsoDate, "date_format");
const optionalAmount = z.number({ invalid_type_error: "amount_format" }).int("amount_format").min(0, "amount_format").max(MAX_AMOUNT_CENTS, "amount_too_large").nullable().default(null);

export const claimCreateSchema = z.object({
  policyId: uuid,
  claimNumber: trimmed(60).default(""),
  accidentDate: isoDate,
  place: requiredText(200),
  description: trimmed(2000).default(""),
  requestedCents: optionalAmount,
  notes: trimmed(2000).default(""),
  /** Only the manager, after the 5 days (owner decision 28/10/2026). */
  lateReason: trimmed(1000).default(""),
});
export type ClaimCreateInput = z.infer<typeof claimCreateSchema>;

export const claimUpdateSchema = z.object({
  version,
  claimNumber: trimmed(60).default(""),
  place: requiredText(200),
  description: trimmed(2000).default(""),
  requestedCents: optionalAmount,
  compensatedCents: optionalAmount,
  /** The claims register (ACAPS, 05/12/2026): who is paid, how and when, and the recourse. */
  beneficiary: trimmed(150).default(""),
  settlementReference: trimmed(60).default(""),
  settlementDate: isoDate.nullable().default(null),
  recourseCents: optionalAmount,
  notes: trimmed(2000).default(""),
  status: z.enum(CLAIM_STATUSES),
  /** Needed to bring back a closed or rejected claim (manager only). */
  reason: trimmed(1000).default(""),
});
export type ClaimUpdateInput = z.infer<typeof claimUpdateSchema>;

export const claimSearchSchema = z.object({
  q: trimmed(100).default(""),
  status: z.enum(["all", "open", ...CLAIM_STATUSES]).default("open"),
  clientId: uuid.optional(),
  policyId: uuid.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(10).max(100).default(25),
});
export type ClaimSearch = z.infer<typeof claimSearchSchema>;

export const contactCreateSchema = z
  .object({
    clientId: uuid,
    policyId: uuid.nullable().default(null),
    kind: z.enum(CONTACT_KINDS),
    promiseDate: isoDate.nullable().default(null),
    note: trimmed(1000).default(""),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "promise" && !v.promiseDate) ctx.addIssue({ code: "custom", message: "required", path: ["promiseDate"] });
    if (v.kind === "note" && !v.note) ctx.addIssue({ code: "custom", message: "required", path: ["note"] });
  });

export const whatsappLinkSchema = z.object({
  clientId: uuid,
  policyId: uuid.nullable().default(null),
  template: z.enum(TEMPLATE_CODES),
  language: z.enum(["ar", "fr"]),
  /** Send to the client who answers for this policy's debt instead of the policy holder. */
  toResponsible: z.boolean().default(false),
});

export const templateUpdateSchema = z.object({ version, bodyAr: requiredText(1000), bodyFr: requiredText(1000) });

// ------------------------------------------------------------------ SMS by the agency's phone (08/12/2026)

/** The same choices as WhatsApp: a template, a language, maybe the responsible client. */
export const smsSendSchema = whatsappLinkSchema;

export const SMS_STATES = ["pending", "processed", "sent", "delivered", "failed"] as const;
export type SmsState = (typeof SMS_STATES)[number];
export type SmsOrigin = "manual" | "auto" | "test";
/** How the program reaches the phone (09/12/2026): the agency's Wi-Fi, or the app's cloud server through the internet. */
export const SMS_MODES = ["local", "cloud"] as const;
export type SmsMode = (typeof SMS_MODES)[number];

export const smsSettingsSchema = z
  .object({
    version,
    /** As the phone app shows it: "192.168.1.50:8080" (http:// and the port 8080 are added if missing). */
    gatewayAddress: trimmed(200).default(""),
    username: trimmed(100).default(""),
    /** Empty: the saved password stays. */
    password: z.string().max(200, "too_long").default(""),
    mode: z.enum(SMS_MODES).default("local"),
    /** The cloud server's credentials, as the app shows them; an empty password keeps the saved one. */
    cloudUsername: trimmed(100).default(""),
    cloudPassword: z.string().max(200, "too_long").default(""),
    autoEnabled: z.boolean(),
    autoTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time_format"),
    renewalDays: z.number().int().min(1, "range").max(60, "range"),
    instalmentDays: z.number().int().min(0, "range").max(30, "range"),
    language: z.enum(["ar", "fr"]),
  })
  .superRefine((v, ctx) => {
    if (v.autoEnabled && v.mode === "local" && !v.gatewayAddress) ctx.addIssue({ code: "custom", message: "required", path: ["gatewayAddress"] });
    if (v.autoEnabled && v.mode === "cloud" && !v.cloudUsername) ctx.addIssue({ code: "custom", message: "required", path: ["cloudUsername"] });
  });
export type SmsSettingsInput = z.infer<typeof smsSettingsSchema>;

/** A test message from the settings, to any mobile number. */
export const smsTestSchema = z.object({ phone: requiredText(30) });

const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENDED = "^{}\\[~]|€\f";

/**
 * How many SMS a text takes: 160 characters in one SMS (153 a part when longer) for plain Latin
 * text; 70 (67 a part) as soon as one character is outside that alphabet, Arabic for instance.
 */
export function smsParts(text: string): number {
  if (!text) return 1;
  let gsm = 0;
  for (const ch of text) {
    if (GSM_BASIC.includes(ch)) gsm += 1;
    else if (GSM_EXTENDED.includes(ch)) gsm += 2;
    else {
      const units = text.length;
      return units <= 70 ? 1 : Math.ceil(units / 67);
    }
  }
  return gsm <= 160 ? 1 : Math.ceil(gsm / 153);
}

/** The search box of the reminders: client, phone, policy, plate or detail (owner decision 04/12/2026). */
export const reminderSearchSchema = z.object({ q: trimmed(100).default("") });

export const reminderSettingsSchema = z.object({
  policyDays: z.number().int().min(1, "range").max(120, "range"),
  instalmentDays: z.number().int().min(0, "range").max(60, "range"),
  chequeDays: z.number().int().min(0, "range").max(60, "range"),
  claimDays: z.number().int().min(1, "range").max(120, "range"),
});
export type ReminderSettings = z.infer<typeof reminderSettingsSchema>;

// ------------------------------------------------------------------ shapes returned by the API

export interface ClaimDto {
  id: string;
  clientId: string;
  clientName: string;
  policyId: string;
  policyNumber: string;
  insurerName: string;
  claimNumber: string | null;
  accidentDate: string;
  declaredOn: string;
  place: string;
  description: string;
  requestedCents: number | null;
  compensatedCents: number | null;
  beneficiary: string;
  settlementReference: string;
  settlementDate: string | null;
  recourseCents: number | null;
  notes: string;
  status: ClaimStatusCode;
  lateReason: string | null;
  createdByName: string;
  updatedAt: string;
  version: number;
}

export interface ContactDto {
  id: string;
  clientId: string;
  policyId: string | null;
  policyNumber: string | null;
  kind: "called" | "no_answer" | "promise" | "note" | "whatsapp" | "sms";
  promiseDate: string | null;
  note: string;
  templateCode: string | null;
  language: "ar" | "fr" | null;
  createdAt: string;
  /** Null for an automatic SMS. */
  createdByName: string | null;
  /** An SMS line: what the phone says about it. */
  smsState: SmsState | null;
  smsError: string | null;
}

export interface TemplateDto {
  code: string;
  bodyAr: string;
  bodyFr: string;
  version: number;
}

export interface WhatsappLinkDto {
  url: string;
  /** The message is too long for a link: it is copied, and pasted in WhatsApp by hand (01/01/2027). */
  paste: boolean;
  text: string;
  phone: string;
}

/** One SMS handed to the agency's phone. */
export interface SmsDto {
  id: string;
  clientId: string | null;
  clientName: string | null;
  policyNumber: string | null;
  /** International form, "+2126…". */
  phone: string;
  body: string;
  parts: number;
  templateCode: string | null;
  language: "ar" | "fr" | null;
  origin: SmsOrigin;
  state: SmsState;
  error: string | null;
  /** A failed message sent again since (01/01/2027). */
  resent: boolean;
  createdAt: string;
  createdByName: string | null;
}

/** The manager's button "send the failed ones again" (owner decision 01/01/2027). */
export interface SmsResendDto {
  sent: number;
  /** Refused again, each for its own reason. */
  failed: number;
  /** Not tried: the phone stopped answering. */
  left: number;
}

export interface SmsSettingsDto {
  mode: SmsMode;
  gatewayAddress: string;
  username: string;
  hasPassword: boolean;
  cloudUsername: string;
  hasCloudPassword: boolean;
  autoEnabled: boolean;
  autoTime: string;
  renewalDays: number;
  instalmentDays: number;
  language: "ar" | "fr";
  version: number;
}

export type ReminderKind =
  | "policy_ending"
  | "instalment_due"
  | "debt_open"
  | "promise_due"
  | "cheque_due"
  | "in_collection"
  | "expense_pending"
  | "unread_messages"
  | "edit_requests"
  | "claim_stale"
  // Phase 8A: the manager's weekly look at drive.google.com.
  | "drive_check";

/** One line of the reminders screen. Amounts and dates come from the server. */
export interface ReminderItemDto {
  kind: ReminderKind;
  /** Stable key for the list. */
  key: string;
  clientId: string | null;
  clientName: string | null;
  phone: string | null;
  policyId: string | null;
  policyNumber: string | null;
  plate: string | null;
  date: string | null;
  amountCents: number | null;
  /** Free detail already in its final form (a claim number, a cheque number…). */
  detail: string | null;
  /** WhatsApp (and SMS) template that fits this line, if any. */
  template: "renewal" | "payment" | "instalment" | null;
  /** A debt line: the client who answers for it, if any (owner decision 03/12/2026). */
  responsibleName: string | null;
}

export interface RemindersDto {
  settings: ReminderSettings;
  groups: { kind: ReminderKind; count: number; items: ReminderItemDto[] }[];
  total: number;
}
