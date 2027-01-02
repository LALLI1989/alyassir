/**
 * Owner decision of 08/12/2026: SMS sent by the agency's Android phone (local server of the
 * "SMS Gateway for Android" app), by hand like WhatsApp and, once live, every working day for
 * renewals and instalments, each one once. A stand-in phone answers here (fake-phone.ts).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, atLocal, businessDay, isoWeekday } from "@alyassir/domain";
import { smsParts, type ContactDto, type SmsDto, type SmsSettingsDto } from "@alyassir/shared";
import { autoMessageId, SmsService } from "../src/followup/sms.service";
import { deadAddress, startFakePhone, type FakePhone } from "./fake-phone";
import { MANAGER, createEmployee, ownerQuery, startApp, type TestApp } from "./harness";
import { appQuery, cert, createClient, createVehicle, mustCreatePolicy, setPeriod, setupCatalog, type Setup } from "./fixtures";

let t: TestApp;
let manager: string;
let s: Setup;
let phone: FakePhone;
const today = () => businessDay(new Date());
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const sms = () => t.app.get(SmsService);

beforeAll(async () => {
  t = await startApp();
  manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
  s = await setupCatalog(t, manager);
  phone = await startFakePhone();
  // Every day is a working day here, whatever day the tests run.
  await ownerQuery(t.db, "UPDATE agency_settings SET work_days = '{1,2,3,4,5,6,7}'");
});
afterAll(async () => {
  await t.close();
  await phone.close();
});

async function employee(name: string, permissions: string[]): Promise<string> {
  const id = await createEmployee(t, manager, name);
  const user = (await t.call("GET", `/api/users/${id}`, { token: manager })).body;
  await t.call("PUT", `/api/users/${id}/permissions`, { token: manager, body: { version: user.version, permissions } });
  return (await t.login(name, "secret1")).accessToken;
}

async function configure(over: Record<string, unknown> = {}) {
  const current = (await t.call("GET", "/api/sms/settings", { token: manager })).body as SmsSettingsDto;
  return t.call("PUT", "/api/sms/settings", {
    token: manager,
    body: {
      version: current.version,
      gatewayAddress: phone.address,
      username: phone.username,
      password: "",
      autoEnabled: false,
      autoTime: "00:00",
      renewalDays: 7,
      instalmentDays: 3,
      language: "ar",
      ...over,
    },
  });
}

async function insured(phoneNumber = "0661234567", over: Record<string, unknown> = {}) {
  const client = await createClient(t, manager, { phone: phoneNumber });
  const vehicle = await createVehicle(t, manager, client);
  const policy = await mustCreatePolicy(t, manager, s, client, [vehicle], over);
  return { client, policy };
}

/** A policy whose cover ends in `days` days. */
async function ending(days: number, phoneNumber = "0661234567") {
  const x = await insured(phoneNumber);
  await setPeriod(t, x.policy.id, addDays(today(), days - 364), addDays(today(), days));
  const period = (await ownerQuery(t.db, "SELECT id FROM policy_periods WHERE policy_id = $1 ORDER BY seq DESC LIMIT 1", [x.policy.id])).rows[0]?.id as string;
  return { ...x, key: `renewal:${period}` };
}

const contacts = async (clientId: string) => (await t.call("GET", `/api/contacts/client/${clientId}`, { token: manager })).body as ContactDto[];
const autoKeys = async () => (await ownerQuery(t.db, "SELECT auto_key FROM sms_messages WHERE origin = 'auto'")).rows.map((r) => r.auto_key as string);
const newDay = () => ownerQuery(t.db, "DELETE FROM job_runs WHERE job = 'sms_auto'");

describe("the phone's settings: the manager alone, the password never comes back", () => {
  it("nothing is sent before the phone is set up", async () => {
    expect((await t.call("GET", "/api/contacts/sms", { token: manager })).body).toEqual({ ready: false });
    const { client, policy } = await insured();
    const res = await t.call("POST", "/api/contacts/sms", { token: manager, body: { clientId: client, policyId: policy.id, template: "renewal", language: "ar" } });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SMS_NOT_CONFIGURED");
  });

  it("employees, even with every permission on clients, cannot read or change it", async () => {
    const emp = await employee("smsemp", ["clients.view", "clients.create", "clients.edit"]);
    for (const [method, url] of [["GET", "/api/sms/settings"], ["PUT", "/api/sms/settings"], ["POST", "/api/sms/test"], ["GET", "/api/sms"]] as const) {
      expect((await t.call(method, url, { token: emp, body: {} })).status, `${method} ${url}`).toBe(403);
    }
  });

  it("the address as the app shows it; a wrong one is refused; automatic sending needs a phone", async () => {
    expect((await configure({ gatewayAddress: "http://x/y?z=1", password: phone.password })).body.fields?.gatewayAddress).toBe("address_format");
    expect((await configure({ gatewayAddress: "", autoEnabled: true })).body.fields?.gatewayAddress).toBe("required");
    const ok = await configure({ password: phone.password });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ gatewayAddress: `http://${phone.address}`, username: "sms", hasPassword: true, autoEnabled: false });
    expect(JSON.stringify(ok.body)).not.toContain(phone.password);
    // Saved again without a password: the saved one stays.
    expect((await configure()).body.hasPassword).toBe(true);
    const audit = await ownerQuery(t.db, "SELECT before, after FROM audit_log WHERE action = 'settings.sms'");
    // The two saves that went through (the refused ones wrote nothing).
    expect(audit.rows.length).toBe(2);
    expect(JSON.stringify(audit.rows)).not.toContain(phone.password);
    expect((await t.call("GET", "/api/contacts/sms", { token: manager })).body).toEqual({ ready: true });
  });

  it("a test message goes to the number typed; the latest messages list it", async () => {
    const res = await t.call("POST", "/api/sms/test", { token: manager, body: { phone: "06 11 22 33 44" } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ origin: "test", phone: "+212611223344", state: "pending", clientId: null });
    expect(phone.received.at(-1)?.phone).toBe("+212611223344");
    const list = (await t.call("GET", "/api/sms", { token: manager })).body as SmsDto[];
    expect(list[0]?.id).toBe(res.body.id);
  });
});

describe("by hand, from the same places as WhatsApp", () => {
  it("the template filled by the server goes to the phone, then into the client's contact log; its state follows the phone", async () => {
    const { client, policy } = await insured("0661234567");
    const before = phone.received.length;
    const res = await t.call("POST", "/api/contacts/sms", { token: manager, body: { clientId: client, policyId: policy.id, template: "renewal", language: "ar" } });
    expect(res.status).toBe(201);
    const sent = res.body as SmsDto;
    expect(sent).toMatchObject({ origin: "manual", phone: "+212661234567", state: "pending", templateCode: "renewal", language: "ar" });
    expect(sent.body).toContain(policy.policyNumber);
    // Arabic: 70 characters a part (67 when there are several).
    expect(sent.parts).toBe(smsParts(sent.body));
    expect(sent.parts).toBe(Math.ceil(sent.body.length / 67));
    expect(sent.parts).toBeGreaterThan(1);
    expect(phone.received.length).toBe(before + 1);
    expect(phone.received.at(-1)).toMatchObject({ id: sent.id, phone: "+212661234567", text: sent.body });
    const log = await contacts(client);
    expect(log[0]).toMatchObject({ kind: "sms", templateCode: "renewal", language: "ar", smsState: "pending" });
    expect(log[0]?.createdByName).not.toBeNull();

    phone.states.set(sent.id, { state: "Delivered" });
    expect(await sms().pollStates()).toBeGreaterThanOrEqual(1);
    expect((await contacts(client))[0]?.smsState).toBe("delivered");
    // Never backwards.
    phone.states.set(sent.id, { state: "Sent" });
    await sms().pollStates();
    expect((await contacts(client))[0]?.smsState).toBe("delivered");
  });

  it("a failure the phone reports shows with its reason", async () => {
    const { client, policy } = await insured();
    const sent = (await t.call("POST", "/api/contacts/sms", { token: manager, body: { clientId: client, policyId: policy.id, template: "payment", language: "fr" } })).body as SmsDto;
    phone.states.set(sent.id, { state: "Failed", error: "RESULT_ERROR_NO_SERVICE" });
    await sms().pollStates();
    expect((await contacts(client))[0]).toMatchObject({ smsState: "failed", smsError: "RESULT_ERROR_NO_SERVICE" });
  });

  it("the instalment template: its amount and its day", async () => {
    const { client, policy } = await insured("0712345678", { totalAmountCents: 400_000, finance: { instalments: { count: 2 } } });
    const first = (await ownerQuery(t.db, "SELECT to_char(due_date, 'YYYY-MM-DD') AS due FROM installments WHERE policy_id = $1 ORDER BY seq LIMIT 1", [policy.id])).rows[0]?.due as string;
    const res = await t.call("POST", "/api/contacts/sms", { token: manager, body: { clientId: client, policyId: policy.id, template: "instalment", language: "fr" } });
    expect(res.status).toBe(201);
    expect(res.body.body).toContain(`est due le ${dmy(first)}`);
    expect(res.body.body).toMatch(/l'échéance de [\d\s ]+,\d\d MAD/);
    expect(res.body.phone).toBe("+212712345678");
  });

  it("a landline cannot receive an SMS; a phone that is off or refuses: a clear error and nothing written", async () => {
    const fixed = await insured("0522123456");
    const before = phone.received.length;
    const landline = await t.call("POST", "/api/contacts/sms", { token: manager, body: { clientId: fixed.client, policyId: fixed.policy.id, template: "renewal", language: "ar" } });
    expect(landline.body.code).toBe("NOT_MOBILE");
    expect(phone.received.length).toBe(before);

    const { client, policy } = await insured();
    const body = { clientId: client, policyId: policy.id, template: "renewal", language: "ar" };
    phone.mode = "down";
    const down = await t.call("POST", "/api/contacts/sms", { token: manager, body });
    phone.mode = "ok";
    expect(down.status).toBe(409);
    expect(down.body.code).toBe("SMS_PHONE_UNREACHABLE");

    await configure({ gatewayAddress: await deadAddress() });
    expect((await t.call("POST", "/api/contacts/sms", { token: manager, body })).body.code).toBe("SMS_PHONE_UNREACHABLE");
    await configure({ password: "wrong-password" });
    expect((await t.call("POST", "/api/contacts/sms", { token: manager, body })).body.code).toBe("SMS_PHONE_REFUSED");
    await configure({ password: phone.password });
    expect((await contacts(client)).filter((c) => c.kind === "sms")).toEqual([]);
    expect(phone.received.length).toBe(before);
  });

  it("the same people as WhatsApp: clients.view", async () => {
    const { client, policy } = await insured();
    const body = { clientId: client, policyId: policy.id, template: "renewal", language: "ar" };
    const viewer = await employee("smsviewer", ["clients.view"]);
    expect((await t.call("POST", "/api/contacts/sms", { token: viewer, body })).status).toBe(201);
    const none = await employee("smsnone", ["policies.view"]);
    expect((await t.call("POST", "/api/contacts/sms", { token: none, body })).status).toBe(403);
  });
});

describe("the failed ones again, by the manager's button only (owner decision 01/01/2027)", () => {
  const byHand = async (x: { client: string; policy: { id: string } }, template: string, language = "ar") => {
    const res = await t.call("POST", "/api/contacts/sms", { token: manager, body: { clientId: x.client, policyId: x.policy.id, template, language } });
    expect(res.status).toBe(201);
    return res.body as SmsDto;
  };
  /** The phone says these messages did not go. */
  const fail = async (...messages: SmsDto[]) => {
    for (const m of messages) phone.states.set(m.id, { state: "Failed", error: "RESULT_ERROR_NO_SERVICE" });
    for (let i = 0; i < 5; i++) await sms().pollStates();
    const rows = (await ownerQuery(t.db, "SELECT id FROM sms_messages WHERE state = 'failed' AND id = ANY($1)", [messages.map((m) => m.id)])).rows;
    expect(rows).toHaveLength(messages.length);
  };
  const count = async () => ((await t.call("GET", "/api/sms/resendable", { token: manager })).body as { count: number }).count;
  const press = () => t.call("POST", "/api/sms/resend-failed", { token: manager, body: {} });
  const settled = () => ownerQuery(t.db, "UPDATE sms_messages SET state = 'delivered' WHERE state = 'failed'");

  it("those still useful, written again with today's number, each one once", async () => {
    await settled();
    expect(await count()).toBe(0);
    const debt = await insured("0661000001");
    const ends = await ending(9, "0661000002");
    const renewed = await ending(8, "0661000003");
    const old = await insured("0661000004");
    const twice = await insured("0661000005");
    const messages = [await byHand(debt, "payment", "fr"), await byHand(ends, "renewal"), await byHand(renewed, "renewal"), await byHand(old, "payment"), await byHand(twice, "payment")];
    const test = (await t.call("POST", "/api/sms/test", { token: manager, body: { phone: "0661000006" } })).body as SmsDto;
    await fail(...messages, test);
    // Renewed since, more than 7 days old, or said again by hand since: not sent again.
    const vehicle = (await ownerQuery(t.db, "SELECT vehicle_id FROM period_vehicles pv JOIN policy_periods pp ON pp.id = pv.period_id WHERE pp.policy_id = $1", [renewed.policy.id])).rows[0]?.vehicle_id as string;
    const renewal = await t.call("POST", `/api/policies/${renewed.policy.id}/renew`, {
      token: manager,
      body: { idempotencyKey: randomUUID(), coverageDurationId: s.months12, totalAmountCents: 130_000, certificates: [{ vehicleId: vehicle, certificateNumber: cert() }] },
    });
    expect(renewal.status, JSON.stringify(renewal.body)).toBe(200);
    await ownerQuery(t.db, "UPDATE sms_messages SET created_at = now() - interval '8 days' WHERE id = $1", [messages[3]?.id]);
    await byHand(twice, "payment");
    expect(await count()).toBe(2);

    // The number was wrong: corrected in the client's file before pressing.
    await ownerQuery(t.db, "UPDATE clients SET phone = '0677000001' WHERE id = $1", [debt.client]);
    const before = phone.received.length;
    const res = await press();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: 2, failed: 0, left: 0 });
    expect(phone.received.slice(before).map((m) => [m.id, m.phone]).sort()).toEqual(
      [
        [autoMessageId(`resend:${messages[0]?.id}`), "+212677000001"],
        [autoMessageId(`resend:${messages[1]?.id}`), "+212661000002"],
      ].sort(),
    );
    const list = (await t.call("GET", "/api/sms", { token: manager })).body as SmsDto[];
    expect(list.find((m) => m.id === messages[0]?.id)).toMatchObject({ state: "failed", resent: true });
    expect(list.find((m) => m.id === autoMessageId(`resend:${messages[0]?.id}`))).toMatchObject({ state: "pending", resent: false, origin: "manual", templateCode: "payment", language: "fr" });
    expect((await contacts(debt.client)).filter((c) => c.kind === "sms")).toHaveLength(2);
    const audit = await ownerQuery(t.db, "SELECT after FROM audit_log WHERE action = 'sms.resend'");
    expect(audit.rows.map((r) => r.after)).toEqual([{ sent: 2, failed: 0, left: 0 }]);
    // Nothing left: pressing again sends nothing.
    expect(await count()).toBe(0);
    expect((await press()).body).toEqual({ sent: 0, failed: 0, left: 0 });
    expect(phone.received.length).toBe(before + 2);
  });

  it("the phone off: a clear error and nothing written; a number it refuses stays failed, with its reason", async () => {
    await settled();
    const message = await byHand(await insured("0661000007"), "payment");
    await fail(message);
    phone.mode = "down";
    const down = await press();
    phone.mode = "ok";
    expect(down.status).toBe(409);
    expect(down.body.code).toBe("SMS_PHONE_UNREACHABLE");
    expect(await count()).toBe(1);
    phone.mode = "reject";
    const refused = await press();
    phone.mode = "ok";
    expect(refused.body).toEqual({ sent: 0, failed: 1, left: 0 });
    const list = (await t.call("GET", "/api/sms", { token: manager })).body as SmsDto[];
    expect(list.find((m) => m.id === message.id)).toMatchObject({ state: "failed", resent: false });
    expect(list.find((m) => m.id === message.id)?.error).toContain("Invalid phone number");
    expect((await press()).body).toEqual({ sent: 1, failed: 0, left: 0 });
  });

  it("the manager alone", async () => {
    const emp = await employee("smsresend", ["clients.view", "clients.edit"]);
    expect((await t.call("GET", "/api/sms/resendable", { token: emp })).status).toBe(403);
    expect((await t.call("POST", "/api/sms/resend-failed", { token: emp, body: {} })).status).toBe(403);
  });
});

describe("every working day, by itself, once live (owner decision 08/12/2026)", () => {
  it("does nothing when off, before going live, before its hour, or on a day off", async () => {
    await configure({ autoEnabled: false });
    expect((await sms().runAuto()).reason).toBe("off");
    await configure({ autoEnabled: true });
    await ownerQuery(t.db, "UPDATE system_info SET historical_mode = 'open', go_live_at = NULL");
    expect((await sms().runAuto()).reason).toBe("historical");
    await ownerQuery(t.db, "UPDATE system_info SET historical_mode = 'locked', go_live_at = now()");
    await configure({ autoEnabled: true, autoTime: "23:59" });
    expect((await sms().runAuto(atLocal(today(), "10:00"))).reason).toBe("early");
    await configure({ autoEnabled: true, autoTime: "00:00" });
    const off = [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== isoWeekday(today()));
    await ownerQuery(t.db, `UPDATE agency_settings SET work_days = '{${off.join(",")}}'`);
    expect((await sms().runAuto()).reason).toBe("not_working_day");
    await ownerQuery(t.db, "UPDATE agency_settings SET work_days = '{1,2,3,4,5,6,7}'");
  });

  it("renewals within 7 days and instalments within 3 days, each one once, from the agency's number", async () => {
    await configure({ autoEnabled: true, autoTime: "00:00", renewalDays: 7, instalmentDays: 3 });
    await newDay();
    const soon = await ending(5);
    const later = await ending(20);
    const fixed = await ending(4, "0522998877");
    const inst = await insured("0687654321", { totalAmountCents: 400_000, finance: { instalments: { count: 2 } } });
    const [first, second] = (await ownerQuery(t.db, "SELECT id FROM installments WHERE policy_id = $1 ORDER BY seq", [inst.policy.id])).rows.map((r) => r.id as string);
    await ownerQuery(t.db, "UPDATE installments SET due_date = $2 WHERE id = $1", [first, addDays(today(), 2)]);
    await ownerQuery(t.db, "UPDATE installments SET due_date = $2 WHERE id = $1", [second, addDays(today(), 40)]);

    const run = await sms().runAuto();
    expect(run.reason).toBeNull();
    expect(run.skipped).toBeGreaterThanOrEqual(1);
    const keys = await autoKeys();
    expect(keys).toContain(soon.key);
    expect(keys).toContain(`instalment:${first}`);
    expect(keys).not.toContain(later.key);
    expect(keys).not.toContain(fixed.key);
    expect(keys).not.toContain(`instalment:${second}`);
    // The id the phone keeps comes from the reminder: the same reminder can never go twice.
    expect(phone.received.some((m) => m.id === autoMessageId(soon.key) && m.phone === "+212661234567")).toBe(true);
    const instText = phone.received.find((m) => m.id === autoMessageId(`instalment:${first}`))?.text ?? "";
    expect(instText).toContain(dmy(addDays(today(), 2)));
    const log = await contacts(soon.client);
    expect(log[0]).toMatchObject({ kind: "sms", templateCode: "renewal", language: "ar", createdByName: null, smsState: "pending" });

    // Done for today; and on another day, already sent reminders do not go again.
    const count = phone.received.length;
    expect((await sms().runAuto()).reason).toBe("done");
    await newDay();
    expect((await sms().runAuto()).sent).toBe(0);
    expect(phone.received.length).toBe(count);
  });

  it("a cut after the phone took a reminder does not send it twice", async () => {
    await newDay();
    const x = await ending(3);
    // The phone took it, the server stopped before writing it down.
    phone.states.set(autoMessageId(x.key), { state: "Pending" });
    const count = phone.received.length;
    const run = await sms().runAuto();
    expect(run.sent).toBe(1);
    expect(phone.received.length).toBe(count);
    expect(await autoKeys()).toContain(x.key);
  });

  it("when the phone does not answer: tried again the next minute, the manager is told once that day", async () => {
    await newDay();
    await ownerQuery(t.db, "UPDATE sms_settings SET alert_day = NULL");
    const x = await ending(6);
    phone.mode = "down";
    expect((await sms().runAuto()).reason).toBe("unreachable");
    expect((await sms().runAuto()).reason).toBe("unreachable");
    const threads = await ownerQuery(t.db, "SELECT count(*)::int AS n FROM message_threads WHERE subject = 'system:sms_phone_unreachable'");
    expect(threads.rows[0]?.n).toBe(1);
    expect(await autoKeys()).not.toContain(x.key);
    phone.mode = "ok";
    const run = await sms().runAuto();
    expect(run.reason).toBeNull();
    expect(await autoKeys()).toContain(x.key);
  });

  it("a message the phone refuses (its number) is written as failed and not tried again", async () => {
    await newDay();
    const x = await ending(2);
    phone.mode = "reject";
    const run = await sms().runAuto();
    phone.mode = "ok";
    expect(run.failed).toBeGreaterThanOrEqual(1);
    const row = (await ownerQuery(t.db, "SELECT state, error FROM sms_messages WHERE auto_key = $1", [x.key])).rows[0];
    expect(row).toMatchObject({ state: "failed" });
    expect(String(row?.error)).toContain("Invalid phone number");
    await newDay();
    const count = phone.received.length;
    await sms().runAuto();
    expect(phone.received.length).toBe(count);
  });

  it("at most 200 automatic messages a day", async () => {
    await newDay();
    const filler = await insured();
    await ownerQuery(
      t.db,
      `INSERT INTO sms_messages (id, client_id, phone, body, parts, origin, auto_key, state)
       SELECT gen_random_uuid(), $1, '+212600000000', 'x', 1, 'auto', 'limit:' || g, 'delivered' FROM generate_series(1, 200) g`,
      [filler.client],
    );
    const x = await ending(1);
    const run = await sms().runAuto();
    expect(run.sent).toBe(0);
    expect(await autoKeys()).not.toContain(x.key);
  });

  it("the application cannot delete a message or rewrite its text", async () => {
    await expect(appQuery(t, "DELETE FROM sms_messages")).rejects.toThrow(/permission denied/);
    await expect(appQuery(t, "UPDATE sms_messages SET body = 'x'")).rejects.toThrow(/permission denied/);
  });
});

describe("through the internet: the app's cloud server, the phone anywhere (owner decision 09/12/2026)", () => {
  let cloud: FakePhone;
  beforeAll(async () => {
    cloud = await startFakePhone({ basePath: "/3rdparty/v1", username: "CLOUDUSR", password: "cloud-secret-9" });
    process.env.ALYASSIR_SMS_CLOUD_URL = cloud.url;
    // The 200 automatic messages of the limit test belong to another day.
    await ownerQuery(t.db, "UPDATE sms_messages SET created_at = created_at - interval '2 days' WHERE auto_key LIKE 'limit:%'");
  });
  afterAll(async () => {
    delete process.env.ALYASSIR_SMS_CLOUD_URL;
    await cloud.close();
  });
  const toCloud = (over: Record<string, unknown> = {}) => configure({ mode: "cloud", cloudUsername: cloud.username, cloudPassword: "", ...over });
  const byHand = async (phoneNumber: string, language = "ar") => {
    const { client, policy } = await insured(phoneNumber);
    const res = await t.call("POST", "/api/contacts/sms", { token: manager, body: { clientId: client, policyId: policy.id, template: "renewal", language } });
    return { client, res };
  };
  /** The state polling takes 20 messages a minute, the longest waiting first. */
  const pollAll = async () => {
    for (let i = 0; i < 6; i++) await sms().pollStates();
  };

  it("its own credentials, kept apart and never sent back; the Wi-Fi ones stay", async () => {
    // The daily sending needs the chosen way to be set up.
    expect((await toCloud({ autoEnabled: true })).body.fields?.cloudPassword).toBe("required");
    const ok = await toCloud({ cloudPassword: cloud.password });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ mode: "cloud", cloudUsername: "CLOUDUSR", hasCloudPassword: true, gatewayAddress: `http://${phone.address}`, hasPassword: true });
    expect(JSON.stringify(ok.body)).not.toContain(cloud.password);
    const audit = await ownerQuery(t.db, "SELECT after FROM audit_log WHERE action = 'settings.sms' ORDER BY id DESC LIMIT 1");
    expect(audit.rows[0]?.after).toMatchObject({ mode: "cloud", cloudUsername: "CLOUDUSR", cloudPasswordChanged: true });
    expect(JSON.stringify(audit.rows)).not.toContain(cloud.password);
    expect((await t.call("GET", "/api/contacts/sms", { token: manager })).body).toEqual({ ready: true });
  });

  it("the test and a message by hand go to the cloud, valid 24 hours; the state comes back the same way", async () => {
    const localCount = phone.received.length;
    const test = await t.call("POST", "/api/sms/test", { token: manager, body: { phone: "0612121212" } });
    expect(test.status).toBe(201);
    expect(cloud.received.at(-1)).toMatchObject({ id: test.body.id, phone: "+212612121212", ttl: 86_400 });
    const { client, res } = await byHand("0662223344", "fr");
    expect(res.status).toBe(201);
    const sent = res.body as SmsDto;
    expect(cloud.received.at(-1)).toMatchObject({ id: sent.id, phone: "+212662223344", ttl: 86_400 });
    expect(phone.received.length).toBe(localCount);
    expect((await ownerQuery(t.db, "SELECT channel FROM sms_messages WHERE id = $1", [sent.id])).rows[0]?.channel).toBe("cloud");
    cloud.states.set(sent.id, { state: "Delivered" });
    await pollAll();
    expect((await contacts(client))[0]).toMatchObject({ kind: "sms", smsState: "delivered" });
  });

  it("back on the Wi-Fi: the cloud credentials stay, and older messages are still asked through the cloud", async () => {
    const { res } = await byHand("0663334455");
    const id = (res.body as SmsDto).id;
    const back = await configure({ cloudUsername: cloud.username });
    expect(back.body).toMatchObject({ mode: "local", cloudUsername: "CLOUDUSR", hasCloudPassword: true });
    cloud.states.set(id, { state: "Sent" });
    await pollAll();
    expect((await ownerQuery(t.db, "SELECT state, channel FROM sms_messages WHERE id = $1", [id])).rows[0]).toMatchObject({ state: "sent", channel: "cloud" });
    // A new message goes the chosen way again.
    const cloudCount = cloud.received.length;
    expect((await byHand("0663334456")).res.status).toBe(201);
    expect(cloud.received.length).toBe(cloudCount);
  });

  it("no internet or no answer from the service: a clear error, nothing written; the daily sending tells the manager once", async () => {
    await toCloud();
    cloud.mode = "down";
    const { client, res } = await byHand("0664445566");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SMS_CLOUD_UNREACHABLE");
    expect(await contacts(client)).toHaveLength(0);

    await toCloud({ autoEnabled: true, autoTime: "00:00" });
    await newDay();
    await ownerQuery(t.db, "UPDATE sms_settings SET alert_day = NULL");
    const x = await ending(5, "0665556677");
    expect((await sms().runAuto()).reason).toBe("unreachable");
    expect((await sms().runAuto()).reason).toBe("unreachable");
    const threads = await ownerQuery(t.db, "SELECT count(*)::int AS n FROM message_threads WHERE subject = 'system:sms_cloud_unreachable'");
    expect(threads.rows[0]?.n).toBe(1);
    expect(await autoKeys()).not.toContain(x.key);
    cloud.mode = "ok";
    expect((await sms().runAuto()).reason).toBeNull();
    expect(await autoKeys()).toContain(x.key);
    expect(cloud.received.some((m) => m.id === autoMessageId(x.key) && m.ttl === 86_400)).toBe(true);
    expect((await ownerQuery(t.db, "SELECT channel FROM sms_messages WHERE auto_key = $1", [x.key])).rows[0]?.channel).toBe("cloud");

    // A cut after the cloud took a reminder: the same id is refused (409), so it never goes twice.
    await newDay();
    const y = await ending(4, "0667778899");
    cloud.states.set(autoMessageId(y.key), { state: "Pending" });
    const count = cloud.received.length;
    expect((await sms().runAuto()).sent).toBe(1);
    expect(cloud.received.length).toBe(count);
    expect(await autoKeys()).toContain(y.key);
    await toCloud({ autoEnabled: false });
  });

  it("a message the phone has not taken after an hour: the manager is told, once a day", async () => {
    await ownerQuery(t.db, "UPDATE sms_settings SET offline_alert_day = NULL");
    expect((await byHand("0668889900")).res.status).toBe(201);
    // Just sent: nothing to say yet.
    expect(await sms().checkCloudOffline()).toBe(false);
    const later = new Date(Date.now() + 2 * 3_600_000);
    expect(await sms().checkCloudOffline(later)).toBe(true);
    expect(await sms().checkCloudOffline(later)).toBe(false);
    const threads = await ownerQuery(t.db, "SELECT count(*)::int AS n FROM message_threads WHERE subject = 'system:sms_phone_offline'");
    expect(threads.rows[0]?.n).toBe(1);
    // After 24 hours the phone will not send it any more: no more alerts for it.
    await ownerQuery(t.db, "UPDATE sms_settings SET offline_alert_day = NULL");
    expect(await sms().checkCloudOffline(new Date(Date.now() + 25 * 3_600_000))).toBe(false);
  });
});
