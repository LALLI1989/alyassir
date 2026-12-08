/**
 * A stand-in for the agency's Android phone in the tests (owner decision 08/12/2026): the local
 * server API of the "SMS Gateway for Android" app, with its basic credentials. Nothing is sent.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakePhone {
  /** As the app shows it: "127.0.0.1:port". */
  address: string;
  username: string;
  password: string;
  /** Every message the phone took, in order. */
  received: { id: string; phone: string; text: string }[];
  /** The app's state per message id ("Pending", "Sent", "Delivered", "Failed"), and its error. */
  states: Map<string, { state: string; error?: string }>;
  /** "down": answers 503 like a stopped app; "reject": refuses every message (400). */
  mode: "ok" | "down" | "reject";
  close: () => Promise<void>;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

export async function startFakePhone(): Promise<FakePhone> {
  const phone: FakePhone = {
    address: "",
    username: "sms",
    password: "phone-secret-1",
    received: [],
    states: new Map(),
    mode: "ok",
    close: async () => undefined,
  };
  const server = createServer((req, res) => {
    void (async () => {
      const auth = `Basic ${Buffer.from(`${phone.username}:${phone.password}`).toString("base64")}`;
      if (req.url === "/health") return send(res, 200, { status: "pass" });
      if (req.headers.authorization !== auth) return send(res, 401, { message: "Unauthorized" });
      if (phone.mode === "down") return send(res, 503, { message: "Service unavailable" });
      if (req.method === "POST" && req.url === "/message") {
        const body = await readJson(req);
        if (phone.mode === "reject") return send(res, 400, { message: "Invalid phone number" });
        const id = String(body.id);
        if (phone.states.has(id)) return send(res, 409, { message: "Message with this ID already exists" });
        const number = (body.phoneNumbers as string[])[0] ?? "";
        phone.received.push({ id, phone: number, text: String((body.textMessage as { text?: string } | undefined)?.text ?? "") });
        phone.states.set(id, { state: "Pending" });
        return send(res, 202, { id, state: "Pending", recipients: [{ phoneNumber: number, state: "Pending" }] });
      }
      const get = /^\/message\/([^/]+)$/.exec(req.url ?? "");
      if (req.method === "GET" && get) {
        const id = decodeURIComponent(get[1] ?? "");
        const s = phone.states.get(id);
        if (!s) return send(res, 404, { message: "Message not found" });
        return send(res, 200, { id, state: s.state, recipients: [{ phoneNumber: "", state: s.state, error: s.error ?? null }] });
      }
      return send(res, 404, { message: "Not found" });
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  phone.address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  phone.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return phone;
}

/** An address where nothing answers (a phone that is off). */
export async function deadAddress(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `127.0.0.1:${port}`;
}
