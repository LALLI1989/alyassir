/**
 * Plain HTTP adapter, used only by the automated interface tests (Playwright) and the browser demo
 * (GitHub Codespaces, test data). No certificate pinning here: never used to reach a real agency server.
 * The tokens are kept in the page's storage so that the windows opened from a page share its session,
 * like the desktop app does (05/12/2026).
 */
import { io, type ManagerOptions, type Socket, type SocketOptions } from "socket.io-client";
import {
  HEADER_AS_OF,
  HEADER_CLIENT_VERSION,
  HEADER_LATE_REASON,
  HEADER_DEVICE,
  HEADER_USER_ACTIVE,
  type ChangeTopic,
  type LoginResponse,
  type RefreshResponse,
} from "@alyassir/shared";
import { asClientError, base64Bytes, operationHeaders, SIGNED_OUT, userIsActive, type Adapter, type RequestOptions, type LinkState, type LoginResult } from "./types";

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://127.0.0.1:4199";
const VERSION = "0.1.0";

type Listener<T> = (value: T) => void;
const changeListeners = new Set<Listener<ChangeTopic>>();
const linkListeners = new Set<Listener<LinkState>>();
const endListeners = new Set<Listener<string>>();

type Tokens = { access: string; refresh: string };
const SESSION_KEY = "alyassir.webSession";
const ENDED_KEY = "alyassir.webSessionEnded";
let socket: Socket | null = null;

function loadTokens(): Tokens | null {
  try {
    const text = localStorage.getItem(SESSION_KEY);
    return text ? (JSON.parse(text) as Tokens) : null;
  } catch {
    return null;
  }
}

function saveTokens(next: Tokens | null, endedCode?: string): void {
  try {
    if (next) {
      localStorage.removeItem(ENDED_KEY);
      localStorage.setItem(SESSION_KEY, JSON.stringify(next));
    } else {
      // Told to the other windows first: they read why the session ended when it disappears.
      localStorage.setItem(ENDED_KEY, endedCode ?? SIGNED_OUT);
      localStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // Storage refused: nothing to share.
  }
}

function headers(options?: RequestOptions, hasBody = true): Record<string, string> {
  const op = operationHeaders(options);
  const access = loadTokens()?.access;
  return {
    ...(op.asOf ? { [HEADER_AS_OF]: op.asOf } : {}),
    ...(op.lateReason ? { [HEADER_LATE_REASON]: op.lateReason } : {}),
    // Like the desktop app: a JSON type only with a body (an empty JSON body is refused).
    ...(hasBody ? { "content-type": "application/json" } : {}),
    [HEADER_CLIENT_VERSION]: VERSION,
    [HEADER_DEVICE]: "BROWSER-TEST",
    [HEADER_USER_ACTIVE]: userIsActive() ? "1" : "0",
    ...(access ? { authorization: `Bearer ${access}` } : {}),
  };
}

async function raw(method: string, path: string, body?: unknown, options?: RequestOptions): Promise<{ status: number; data: unknown }> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { method, headers: headers(options, body !== undefined), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  } catch {
    throw { code: "NETWORK" };
  }
  const text = await res.text();
  return { status: res.status, data: text ? (JSON.parse(text) as unknown) : null };
}

/** Ends the session in this window only. */
function endHere(code: string): void {
  socket?.disconnect();
  socket = null;
  endListeners.forEach((l) => l(code));
}

function endSession(code: string): void {
  saveTokens(null, code);
  endHere(code);
}

// Another window of this page signed out, or learnt that the session ended.
window.addEventListener("storage", (event) => {
  if (event.key !== SESSION_KEY || event.newValue !== null || !socket) return;
  let code = SIGNED_OUT;
  try {
    code = localStorage.getItem(ENDED_KEY) ?? SIGNED_OUT;
  } catch {
    code = SIGNED_OUT;
  }
  endHere(code);
});

function connectSocket(): void {
  socket?.disconnect();
  const options: Partial<ManagerOptions & SocketOptions> = { path: "/socket.io", transports: ["websocket"], auth: (cb) => cb({ token: loadTokens()?.access ?? "" }) };
  // Empty address: the same address as the page (demo behind the interface's proxy).
  socket = BASE ? io(BASE, options) : io(options);
  socket.on("connect", () => linkListeners.forEach((l) => l("connected")));
  socket.on("disconnect", (reason) => {
    linkListeners.forEach((l) => l("disconnected"));
    // Cut by the server (the account signed in on another computer...): one request says why.
    if (reason === "io server disconnect") void webAdapter.request("GET", "/api/me").catch(() => undefined);
  });
  socket.on("changed", (signal: { topic: ChangeTopic }) => changeListeners.forEach((l) => l(signal.topic)));
}

/** One refresh at a time for all the windows; a window that finds new tokens uses them. */
async function refresh(used: string | undefined): Promise<boolean> {
  const run = async (): Promise<boolean> => {
    const current = loadTokens();
    if (!current) return false;
    if (current.access !== used) return true;
    const r = await raw("POST", "/api/auth/refresh", { refreshToken: current.refresh });
    if (r.status !== 200) return false;
    const data = r.data as RefreshResponse;
    saveTokens({ access: data.accessToken, refresh: data.refreshToken });
    return true;
  };
  return navigator.locks ? navigator.locks.request("alyassir-refresh", run) : run();
}

export const webAdapter: Adapter = {
  needsServerSetup: false,
  probe: () => Promise.reject({ code: "protocol" }),
  check: async () => (await raw("GET", "/api/health")).data as Awaited<ReturnType<Adapter["check"]>>,
  loadServer: async () => ({ url: BASE, fingerprint: "" }),
  saveServer: async () => undefined,

  async login(username, password): Promise<LoginResult> {
    const r = await raw("POST", "/api/auth/login", { username, password });
    if (r.status !== 200) throw asClientError(r.data);
    const { accessToken, refreshToken, ...rest } = r.data as LoginResponse;
    saveTokens({ access: accessToken, refresh: refreshToken });
    connectSocket();
    return rest;
  },

  async recover(username, code, newPassword) {
    const r = await raw("POST", "/api/auth/recover", { username, code, newPassword });
    if (r.status !== 200) throw asClientError(r.data);
    return r.data as { recoveryCode: string };
  },

  async logout() {
    if (loadTokens()) await raw("POST", "/api/auth/logout").catch(() => undefined);
    saveTokens(null, SIGNED_OUT);
    socket?.disconnect();
    socket = null;
  },

  async openWindow(view: string): Promise<void> {
    window.open(`${window.location.pathname}#view=${encodeURIComponent(view)}`, "_blank");
  },

  async closeWindow(): Promise<void> {
    window.close();
  },

  async resume(): Promise<LoginResult | null> {
    if (!loadTokens()) return null;
    try {
      const me = await this.request<LoginResult["me"]>("GET", "/api/me");
      const health = await this.check();
      connectSocket();
      return { me, serverVersion: health.version, accessTokenExpiresIn: 0 };
    } catch {
      return null;
    }
  },

  async openWhatsapp(url: string): Promise<void> {
    window.open(url, "_blank", "noopener");
  },

  async saveFile(fileName: string, dataBase64: string): Promise<string | null> {
    const blob = new Blob([base64Bytes(dataBase64)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return null;
  },

  async request<T>(method: string, path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    const used = loadTokens()?.access;
    let r = await raw(method, path, body, options);
    if (r.status === 401 && (r.data as { code?: string } | null)?.code === "UNAUTHENTICATED" && (await refresh(used))) {
      r = await raw(method, path, body, options);
    }
    if (r.status === 401) {
      const code = (r.data as { code?: string } | null)?.code ?? "UNAUTHENTICATED";
      endSession(code);
    }
    if (r.status >= 400) throw asClientError(r.data);
    return r.data as T;
  },

  onChange: (l) => (changeListeners.add(l), () => void changeListeners.delete(l)),
  onLink: (l) => (linkListeners.add(l), () => void linkListeners.delete(l)),
  onSessionEnded: (l) => (endListeners.add(l), () => void endListeners.delete(l)),
};
