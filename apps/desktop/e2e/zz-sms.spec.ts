/**
 * Owner decision of 08/12/2026: SMS sent by the agency's Android phone. A stand-in phone answers
 * like the "SMS Gateway for Android" app (local server). The manager sets it up in the settings and
 * sends a test; then a renewal reminder goes by SMS from the reminders, and shows in the contact log.
 * Then (09/12/2026) the same through the internet: the app's cloud server, so the phone may be
 * anywhere; a stand-in cloud answers on the port the e2e server is given (playwright.config.ts).
 * Takes the screenshots 39- to 42-.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import type { ar as Texts } from "@alyassir/i18n";

const load = (lang: string) =>
  JSON.parse(readFileSync(new URL(`../../../packages/i18n/src/${lang}.json`, import.meta.url), "utf8")) as typeof Texts;
const ar = load("ar");
const APP_VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
const OUT = new URL("../screenshots/", import.meta.url).pathname;
const API = "http://127.0.0.1:4199";

test.use({ viewport: { width: 1440, height: 900 } });

const USER = "sms";
const PASSWORD = "phone-secret-1";
const CLOUD_USER = "CLOUDUSR";
const CLOUD_PASSWORD = "cloud-secret-9";
/** Where the e2e server looks for the cloud (ALYASSIR_SMS_CLOUD_URL in playwright.config.ts). */
const CLOUD_PORT = 4194;
const received: { id: string; phone: string; text: string }[] = [];
const cloudReceived: { id: string; phone: string; text: string; ttl?: number }[] = [];
/** Numbers whose next message the phone cannot send. */
const failing = new Set<string>();
let server: Server;
let cloud: Server;
let address = "";

/** The app's API: "/messages" (the local server also takes "/message"), with its basic credentials. */
function fakePhone(user: string, password: string, base: string, into: { id: string; phone: string; text: string; ttl?: number }[]): Server {
  return createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.headers.authorization !== `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`) return reply(401, { message: "Unauthorized" });
      if (req.method === "POST" && (req.url === `${base}/messages` || req.url === `${base}/message`)) {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: string; phoneNumbers: string[]; textMessage: { text: string }; ttl?: number };
        into.push({ id: body.id, phone: body.phoneNumbers[0] ?? "", text: body.textMessage.text, ...(body.ttl ? { ttl: body.ttl } : {}) });
        if (failing.delete(body.phoneNumbers[0] ?? "")) return reply(202, { id: body.id, state: "Failed", recipients: [{ phoneNumber: body.phoneNumbers[0], state: "Failed", error: "RESULT_ERROR_NO_SERVICE" }] });
        return reply(202, { id: body.id, state: "Pending", recipients: [{ phoneNumber: body.phoneNumbers[0], state: "Pending" }] });
      }
      return reply(404, { message: "Not found" });
    });
  });
}

test.beforeAll(async () => {
  server = fakePhone(USER, PASSWORD, "", received);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  cloud = fakePhone(CLOUD_USER, CLOUD_PASSWORD, "/3rdparty/v1", cloudReceived);
  await new Promise<void>((resolve) => cloud.listen(CLOUD_PORT, "127.0.0.1", resolve));
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => cloud.close(() => resolve()));
});

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
}

test("the manager sets up the agency's phone, sends a test, then a renewal reminder by SMS", async ({ page, request }) => {
  const base = { "x-alyassir-client-version": APP_VERSION };
  const token = (await (await request.post(`${API}/api/auth/login`, { data: { username: "manager", password: "manager-pass" }, headers: base })).json()).accessToken as string;
  const auth = { ...base, authorization: `Bearer ${token}` };
  const catalog = await (await request.get(`${API}/api/insurance/catalog`, { headers: auth })).json();
  const type = catalog.types.find((x: { name: string }) => x.name === "Assurance moto").id as string;
  const duration = catalog.durations.find((d: { months: number }) => d.months === 1).id as string;
  const madeClient = await request.post(`${API}/api/clients`, { headers: auth, data: { kind: "individual", fullName: "Karima RAPPEL", idType: "cin", idNumber: "SM661998", phone: "0661998877" } });
  expect(madeClient.ok(), await madeClient.text()).toBe(true);
  const client = await madeClient.json();
  const madeVehicle = await request.post(`${API}/api/vehicles`, { headers: auth, data: { clientId: client.id, plateType: "ww", plate: "WW661998", fiscalPower: 4, fuel: "petrol", brand: "Yamaha" } });
  expect(madeVehicle.ok(), await madeVehicle.text()).toBe(true);
  const vehicle = await madeVehicle.json();
  // One month: it ends within the 30 days of the reminders.
  const created = await request.post(`${API}/api/policies`, {
    headers: auth,
    data: { idempotencyKey: crypto.randomUUID(), clientId: client.id, insuranceTypeId: type, policyNumber: "POL-SMS-001", coverageDurationId: duration, totalAmountCents: 90_000, isFleet: false, vehicles: [{ vehicleId: vehicle.id, certificateNumber: "ATT-SMS-001" }] },
  });
  expect(created.status(), await created.text()).toBe(201);

  await signIn(page);
  // No phone yet: no SMS button anywhere.
  await page.getByRole("button", { name: ar.shell.reminders }).first().click();
  await page.getByLabel(ar.common.search).fill("Karima RAPPEL");
  const row = page.getByTestId("reminders-policy_ending").getByRole("row", { name: /Karima RAPPEL/ });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: ar.followup.whatsapp, exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: ar.followup.sms, exact: true })).toHaveCount(0);

  // The settings: the address as the app shows it, its username and password; then a test.
  await page.getByRole("button", { name: ar.shell.settings, exact: true }).click();
  const card = page.getByTestId("sms-settings");
  await card.getByLabel(ar.sms.gatewayAddress).fill(address);
  await card.getByLabel(ar.sms.username).fill(USER);
  await card.getByLabel(ar.sms.password).fill(PASSWORD);
  await card.getByRole("button", { name: ar.common.save, exact: true }).click();
  await expect(card.getByText(ar.common.saved)).toBeVisible();
  await expect(card.getByText(ar.sms.passwordSaved)).toBeVisible();
  await expect(card.getByLabel(ar.sms.gatewayAddress)).toHaveValue(`http://${address}`);
  await card.getByLabel(ar.sms.testPhone).fill("0661998877");
  await card.getByRole("button", { name: ar.sms.testSend }).click();
  await expect(card.getByTestId("sms-test-ok")).toContainText(ar.followup.smsStates.pending);
  expect(received.at(-1)?.phone).toBe("+212661998877");
  await expect(card.getByTestId("sms-messages")).toContainText(ar.sms.origins.test);
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: `${OUT}39-sms-settings.png` });

  // From the reminders: the renewal template, filled by the server, handed to the phone.
  await page.getByRole("button", { name: ar.shell.reminders }).first().click();
  await page.getByLabel(ar.common.search).fill("Karima RAPPEL");
  await row.getByRole("button", { name: ar.followup.sms, exact: true }).click();
  const dialog = page.getByTestId("sms-dialog");
  await expect(dialog.getByLabel(ar.followup.template)).toHaveValue("renewal");
  await dialog.getByRole("button", { name: ar.followup.sendSms }).click();
  await expect(dialog.getByTestId("sms-text")).toContainText("POL-SMS-001");
  await expect(dialog.getByTestId("sms-text")).toContainText("Karima RAPPEL");
  await expect(dialog.getByTestId("sms-state")).toHaveText(ar.followup.smsStates.pending);
  expect(received.at(-1)?.text).toContain("POL-SMS-001");
  await page.screenshot({ path: `${OUT}40-sms-send.png` });
  await dialog.getByRole("button", { name: ar.common.close }).first().click();

  // The client's contact log keeps it, with what the phone says.
  await page.getByRole("button", { name: ar.modules.clients, exact: true }).click();
  await page.getByLabel(ar.common.search).fill("Karima RAPPEL");
  await page.getByRole("row", { name: /Karima RAPPEL/ }).getByRole("button", { name: ar.common.open }).click();
  const log = page.getByTestId("contacts");
  await expect(log).toContainText(ar.followup.contactKinds.sms);
  await expect(log.getByTestId("sms-state").first()).toHaveText(ar.followup.smsStates.pending);
  await log.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}41-sms-contact-log.png` });

  // Through the internet (09/12/2026): the cloud's own credentials, a clear privacy line, then a test.
  await page.getByRole("button", { name: ar.shell.settings, exact: true }).click();
  const card2 = page.getByTestId("sms-settings");
  await card2.getByLabel(ar.sms.mode).selectOption("cloud");
  await expect(card2.getByTestId("sms-cloud-privacy")).toHaveText(ar.sms.cloudPrivacy);
  await expect(card2.getByLabel(ar.sms.gatewayAddress)).toHaveCount(0);
  await card2.getByLabel(ar.sms.username).fill(CLOUD_USER);
  await card2.getByLabel(ar.sms.password).fill(CLOUD_PASSWORD);
  await card2.getByRole("button", { name: ar.common.save, exact: true }).click();
  await expect(card2.getByText(ar.common.saved)).toBeVisible();
  await card2.getByLabel(ar.sms.testPhone).fill("0661998877");
  await card2.getByRole("button", { name: ar.sms.testSend }).click();
  await expect(card2.getByTestId("sms-test-ok")).toContainText(ar.sms.testOkCloud);
  expect(cloudReceived.at(-1)).toMatchObject({ phone: "+212661998877", ttl: 86_400 });
  await card2.scrollIntoViewIfNeeded();
  await card2.screenshot({ path: `${OUT}42-sms-cloud.png` });
});

test("a failed SMS goes again by the manager's button (owner decision 01/01/2027)", async ({ page, request }) => {
  const base = { "x-alyassir-client-version": APP_VERSION };
  const token = (await (await request.post(`${API}/api/auth/login`, { data: { username: "manager", password: "manager-pass" }, headers: base })).json()).accessToken as string;
  const auth = { ...base, authorization: `Bearer ${token}` };
  const clients = (await (await request.get(`${API}/api/clients?pageSize=100&q=RAPPEL`, { headers: auth })).json()).items as { id: string; fullName: string }[];
  const client = clients.find((c) => c.fullName === "Karima RAPPEL");
  failing.add("+212661998877");
  const made = await request.post(`${API}/api/contacts/sms`, { headers: auth, data: { clientId: client?.id, template: "renewal", language: "fr" } });
  expect(made.status(), await made.text()).toBe(201);
  expect((await made.json()).state).toBe("failed");

  await signIn(page);
  await page.getByRole("button", { name: ar.shell.settings, exact: true }).click();
  const card = page.getByTestId("sms-settings");
  const button = ar.sms.resend.replace("{{count}}", "1");
  await card.getByRole("button", { name: button }).click();
  const dialog = page.getByTestId("sms-resend");
  await expect(dialog).toContainText(ar.sms.resendText.replace("{{count}}", "1"));
  await page.screenshot({ path: `${OUT}53-sms-resend.png` });
  await dialog.getByRole("button", { name: button }).click();
  await expect(dialog).toContainText(ar.sms.resendDone.replace("{{sent}}", "1"));
  expect(cloudReceived.at(-1)?.phone).toBe("+212661998877");
  await dialog.getByRole("button", { name: ar.common.close }).click();
  await expect(card.getByRole("button", { name: button })).toHaveCount(0);
  await expect(card.getByTestId("sms-messages")).toContainText(ar.sms.resent);
});
