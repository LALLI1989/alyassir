/**
 * The agency's Android phone and the open-source "SMS Gateway for Android" app, reached one of two
 * ways (owner decisions 08/12/2026 and 09/12/2026), with the same API and basic credentials:
 *   - "local": the app's local server on the agency's Wi-Fi ("http://192.168.1.50:8080");
 *   - "cloud": the app's public cloud server through the internet, so the phone may be anywhere.
 *   POST /messages       { id, textMessage: { text }, phoneNumbers: [...], withDeliveryReport } -> 202
 *   GET  /messages/{id}  { state, recipients: [{ phoneNumber, state, error }] }
 * The same id again is refused with 409 by both. The phone sends from the agency's own number.
 */
import type { SmsMode, SmsState } from "@alyassir/shared";

export interface GatewayConfig {
  channel: SmsMode;
  /** "http://192.168.1.50:8080" (normalizeGatewayUrl), or the cloud server's API (smsCloudUrl). */
  url: string;
  username: string;
  password: string;
}

/** The app's public cloud server. Tests point it at a stand-in with ALYASSIR_SMS_CLOUD_URL. */
export function smsCloudUrl(): string {
  return (process.env.ALYASSIR_SMS_CLOUD_URL || "https://api.sms-gate.app/3rdparty/v1").replace(/\/+$/, "");
}

/** Through the cloud, a message the phone has not taken within 24 hours is not sent any more. */
export const CLOUD_TTL_SECONDS = 86_400;

/**
 * "unreachable": no answer (off, not on the Wi-Fi, app stopped); "refused": it answered no, with
 * its HTTP status (401/403: wrong username or password; 400: this message, e.g. its number).
 */
export class GatewayError extends Error {
  constructor(
    readonly kind: "unreachable" | "refused",
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
  }

  /** The phone refuses everything (credentials), not only this one message. */
  get blocksAll(): boolean {
    return this.kind === "unreachable" || this.status === 401 || this.status === 403;
  }
}

const TIMEOUT_MS = 10_000;

/** The app's states (Pending, Processed, Sent, Delivered, Failed, Cancelled) in the program's words. */
export function gatewayState(state: unknown): SmsState {
  switch (String(state ?? "").toLowerCase()) {
    case "processed":
      return "processed";
    case "sent":
      return "sent";
    case "delivered":
      return "delivered";
    case "failed":
    case "cancelled":
    case "cancelling":
      return "failed";
    default:
      return "pending";
  }
}

interface GatewayMessage {
  state?: unknown;
  recipients?: { phoneNumber?: unknown; state?: unknown; error?: unknown }[];
}

function stateOf(body: GatewayMessage): { state: SmsState; error: string | null } {
  // One recipient per message: its own state says the most (and carries the error).
  const r = Array.isArray(body.recipients) ? body.recipients[0] : undefined;
  const state = gatewayState(r?.state ?? body.state);
  const error = typeof r?.error === "string" && r.error ? r.error.slice(0, 500) : null;
  return { state, error };
}

async function call(cfg: GatewayConfig, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  let res: Response;
  try {
    res = await fetch(`${cfg.url}${path}`, {
      method,
      headers: {
        authorization: `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`).toString("base64")}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new GatewayError("unreachable", e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e));
  }
  const text = await res.text().catch(() => "");
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.status === 401 || res.status === 403) throw new GatewayError("refused", `HTTP ${res.status}: wrong username or password`, res.status);
  if (res.status >= 500) throw new GatewayError("unreachable", `HTTP ${res.status}: ${messageOf(json, text)}`);
  return { status: res.status, json };
}

function messageOf(json: unknown, text: string): string {
  const m = json && typeof json === "object" && "message" in json ? (json as { message: unknown }).message : null;
  return (typeof m === "string" && m ? m : text).slice(0, 300);
}

/**
 * Hands one SMS to the phone under our own id. The same id again (a retry after a cut) is taken as
 * already accepted (409), so a reminder is never sent twice.
 */
export async function gatewaySend(cfg: GatewayConfig, message: { id: string; phone: string; text: string }): Promise<{ state: SmsState; error: string | null }> {
  const { status, json } = await call(cfg, "POST", "/messages", {
    id: message.id,
    textMessage: { text: message.text },
    phoneNumbers: [message.phone],
    withDeliveryReport: true,
    ...(cfg.channel === "cloud" ? { ttl: CLOUD_TTL_SECONDS } : {}),
  });
  if (status === 409) return { state: "pending", error: null };
  if (status < 200 || status >= 300) throw new GatewayError("refused", `HTTP ${status}: ${messageOf(json, "")}`, status);
  return stateOf((json ?? {}) as GatewayMessage);
}

/** What the phone says now about a message it took; null when it does not know it (any more). */
export async function gatewayStatus(cfg: GatewayConfig, id: string): Promise<{ state: SmsState; error: string | null } | null> {
  const { status, json } = await call(cfg, "GET", `/messages/${encodeURIComponent(id)}`);
  if (status === 404) return null;
  if (status < 200 || status >= 300) throw new GatewayError("refused", `HTTP ${status}: ${messageOf(json, "")}`, status);
  return stateOf((json ?? {}) as GatewayMessage);
}
