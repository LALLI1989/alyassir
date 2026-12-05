/**
 * The only door between the interface and the outside world (SPEC 3.1). The desktop build uses
 * Tauri (tauri.ts); automated UI tests use plain HTTP (web.ts). A web version later = a new adapter.
 */
import type { ApiError, ChangeTopic, LoginResponse } from "@alyassir/shared";

export interface Health {
  app: string;
  status: "ok" | "error";
  database: "ok" | "unreachable";
  version: string;
  serverTime: string;
}

export interface Probe {
  url: string;
  fingerprint: string;
  health: Health;
}

export interface SavedServer {
  url: string;
  fingerprint: string;
}

export type LinkErrorCode = "invalid_address" | "unreachable" | "fingerprint_mismatch" | "not_alyassir" | "protocol";

export interface LinkError {
  code: LinkErrorCode;
  detail?: string;
  seen?: string;
}

/** Login answer without tokens: tokens never reach the interface code. */
export type LoginResult = Omit<LoginResponse, "accessToken" | "refreshToken">;

/** API errors plus NETWORK (server unreachable) and FINGERPRINT_MISMATCH. */
export type ClientError = Omit<ApiError, "code"> & { code: ApiError["code"] | "NETWORK" | "FINGERPRINT_MISMATCH"; lockedUntil?: string; seen?: string };

export type LinkState = "connected" | "disconnected";

export interface Adapter {
  /** True when a server must be chosen and confirmed (desktop); false in browser tests. */
  readonly needsServerSetup: boolean;
  probe(address: string): Promise<Probe>;
  check(): Promise<Health>;
  loadServer(): Promise<SavedServer | null>;
  saveServer(server: SavedServer): Promise<void>;

  login(username: string, password: string): Promise<LoginResult>;
  /** Phase 8A: new manager password with the printed recovery code; returns the new code (shown once). */
  recover(username: string, code: string, newPassword: string): Promise<{ recoveryCode: string }>;
  logout(): Promise<void>;
  request<T>(method: string, path: string, body?: unknown, options?: RequestOptions): Promise<T>;
  /** Opens a wa.me link in the browser of the computer (SPEC 18.4). */
  openWhatsapp(url: string): Promise<void>;
  /** Saves a report file (Excel); returns where it was saved (desktop: the Downloads folder). */
  saveFile(fileName: string, dataBase64: string): Promise<string | null>;

  /** 05/12/2026: another window of the program on this page (see lib/windows.tsx), sharing this session. */
  openWindow(view: string): Promise<void>;
  /** Closes this window (an extra window, when the session ends). */
  closeWindow(): Promise<void>;
  /** The session already open in this program, for an extra window; null when there is none. */
  resume(): Promise<LoginResult | null>;

  onChange(listener: (topic: ChangeTopic) => void): () => void;
  onLink(listener: (state: LinkState) => void): () => void;
  /** The session ended: its code, or SIGNED_OUT when a window of this program signed out. */
  onSessionEnded(listener: (code: string) => void): () => void;
}

/** Code of a sign-out done in another window of this program (not an error). */
export const SIGNED_OUT = "SIGNED_OUT";

/**
 * Recent keyboard or mouse use: only that keeps a session alive on the server. Shared by all the
 * windows of the program (same storage), so working in one window keeps the others signed in.
 */
const INPUT_KEY = "alyassir.lastInput";
let lastInput = Date.now();
let lastShared = 0;
export function noteUserInput(): void {
  lastInput = Date.now();
  if (lastInput - lastShared < 5_000) return;
  lastShared = lastInput;
  try {
    localStorage.setItem(INPUT_KEY, String(lastInput));
  } catch {
    // This window still counts its own use.
  }
}
export function userIsActive(): boolean {
  return Date.now() - lastInput < 60_000;
}
export function lastUserInput(): number {
  let shared = 0;
  try {
    shared = Number(localStorage.getItem(INPUT_KEY)) || 0;
  } catch {
    shared = 0;
  }
  return Math.max(lastInput, shared);
}

export function asClientError(error: unknown): ClientError {
  if (typeof error === "object" && error !== null && "code" in error && typeof (error as { code: unknown }).code === "string") {
    return error as ClientError;
  }
  return { code: "NETWORK" };
}

export function base64Bytes(data: string): Uint8Array<ArrayBuffer> {
  const bin = atob(data);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Historical entry (Phase 7): the operation date chosen by the manager, sent with every request. */
let operationDay: string | null = null;
export function setOperationDay(day: string | null): void {
  operationDay = day;
}
export function currentOperationDay(): string | null {
  return operationDay;
}

/** A late policy after going live: its old date and the manager's reason, for this request only. */
export interface RequestOptions {
  asOf?: string;
  lateReason?: string;
}

export function operationHeaders(options?: RequestOptions): { asOf: string | null; lateReason: string | null } {
  const asOf = options?.asOf ?? operationDay;
  return { asOf: asOf ?? null, lateReason: options?.lateReason ? encodeURIComponent(options.lateReason) : null };
}
