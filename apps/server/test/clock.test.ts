/**
 * A wrong clock on the server computer (owner decision 28/12/2026): nothing new is recorded, nothing
 * runs by itself, no backup is removed; it ends when the clock is right or the manager confirms it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ClockDto } from "@alyassir/shared";
import { BackupJobs } from "../src/backups/backup-jobs";
import { cleanOld, type BackupFile } from "../src/backups/files";
import { ClockService } from "../src/clock/clock.service";
import { SmsService } from "../src/followup/sms.service";
import { JobsService } from "../src/money/jobs.service";
import { MANAGER, createEmployee, ownerQuery, startApp, type TestApp } from "./harness";

const MIN = 60_000;
const DAY = 86_400_000;
let t: TestApp;
let clock: ClockService;
let manager = "";
let shift = 0;
let passed = 0;
const base = Date.now();

/** A computer whose clock and running time the test decides. */
function fake(): void {
  clock.now = () => base + passed + shift;
  clock.elapsed = () => passed;
}
const newClient = (n: number) => ({ kind: "individual", fullName: `Client HORLOGE ${n}`, idType: "cin", idNumber: `HO10000${n}`, phone: "0661234567" });
const saveClient = (n: number) => t.call("POST", "/api/clients", { token: manager, body: newClient(n) });
const view = async () => (await t.call("GET", "/api/system/clock", { token: manager })).body as ClockDto;
const row = async () => (await ownerQuery(t.db, "SELECT * FROM clock_watch")).rows[0] as { state: string; last_seen_at: Date };
/** The server stops, `off` milliseconds go by, the server starts and reads what it knew. */
async function restart(off: number): Promise<void> {
  await clock.save();
  passed += off;
  await clock.load();
}

beforeAll(async () => {
  t = await startApp({ backup: true });
  clock = t.app.get(ClockService);
  manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
  await createEmployee(t, manager, "horloge");
  fake();
  await clock.load();
});
afterEach(async () => {
  await clock.save();
  // Right clock again, nothing remembered.
  shift = 0;
  await ownerQuery(t.db, "UPDATE clock_watch SET state = 'new', last_seen_at = NULL, doubt_since = NULL");
  await clock.load();
  expect(await clock.doubtful()).toBe(false);
});
afterAll(() => t.close());

describe("while the server runs", () => {
  it("the clock goes back one hour: new entries refused, reading and sign-in work; right again: work goes on", async () => {
    expect((await saveClient(1)).status).toBe(201);
    shift = -60 * MIN;
    const refused = await saveClient(2);
    expect(refused.status).toBe(423);
    expect(refused.body.code).toBe("CLOCK_DOUBTFUL");
    expect(await view()).toMatchObject({ doubtful: true, reason: "back" });
    expect((await t.call("GET", "/api/clients", { token: manager })).status).toBe(200);
    expect((await t.call("POST", "/api/reports/payments", { token: manager, body: { language: "fr" } })).status).toBe(200);
    expect((await t.call("POST", "/api/auth/login", { body: { ...MANAGER } })).status).toBe(200);
    manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
    shift = 0;
    expect((await saveClient(2)).status).toBe(201);
    expect(await view()).toMatchObject({ doubtful: false, reason: null, since: null });
    await clock.save();
    const log = await ownerQuery(t.db, "SELECT action FROM audit_log WHERE action LIKE 'system.clock%' ORDER BY id");
    expect(log.rows.map((r) => r.action)).toEqual(["system.clock_doubt", "system.clock_ok"]);
  });

  it("the clock jumps 3 months ahead: no debt, no automatic SMS, no backup, no USB month", async () => {
    shift = 90 * DAY;
    expect(await view()).toMatchObject({ doubtful: true, reason: "jump" });
    const before = await ownerQuery(t.db, "SELECT (SELECT count(*) FROM job_runs) AS jobs, (SELECT count(*) FROM backup_runs) AS backups, (SELECT count(*) FROM usb_backup_gates) AS gates");
    expect(await t.app.get(JobsService).liveTick()).toBe(0);
    await ownerQuery(t.db, "UPDATE sms_settings SET auto_enabled = true, gateway_url = 'http://192.168.1.50:8080', username = 'u', password = 'p'");
    expect((await t.app.get(SmsService).runAuto(new Date(clock.now()))).reason).toBe("clock");
    await ownerQuery(t.db, "UPDATE sms_settings SET auto_enabled = false, gateway_url = '', username = '', password = ''");
    await t.app.get(BackupJobs).run(new Date(clock.now()));
    expect((await t.call("GET", "/api/backups/usb", { token: manager })).status).toBe(200);
    const after = await ownerQuery(t.db, "SELECT (SELECT count(*) FROM job_runs) AS jobs, (SELECT count(*) FROM backup_runs) AS backups, (SELECT count(*) FROM usb_backup_gates) AS gates");
    expect(after.rows).toEqual(before.rows);
  });

  it("a small correction, and a night of 14 hours asleep, are not doubtful", async () => {
    shift = 9 * MIN;
    expect(await clock.doubtful()).toBe(false);
    shift = 0;
    expect(await clock.doubtful()).toBe(false);
    passed += 14 * 60 * MIN;
    expect(await clock.doubtful()).toBe(false);
  });
});

describe("after a restart", () => {
  it("off for 3 days: nothing asked; off for 8 days: the manager confirms once", async () => {
    await restart(3 * DAY);
    expect(await clock.doubtful()).toBe(false);
    await restart(8 * DAY);
    expect(await view()).toMatchObject({ doubtful: true, reason: "off" });
    expect((await saveClient(3)).body.code).toBe("CLOCK_DOUBTFUL");

    const emp = (await t.login("horloge", "secret1")).accessToken;
    expect((await t.call("POST", "/api/system/clock/confirm", { token: emp, body: { password: "secret1" } })).body.code).toBe("FORBIDDEN");
    expect((await t.call("POST", "/api/system/clock/confirm", { token: manager, body: { password: "wrong" } })).body.code).toBe("WRONG_PASSWORD");
    expect(await view()).toMatchObject({ doubtful: true });
    const ok = await t.call("POST", "/api/system/clock/confirm", { token: manager, body: { password: MANAGER.password } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ doubtful: false });
    expect((await saveClient(3)).status).toBe(201);
    const log = await ownerQuery(t.db, "SELECT user_id, after FROM audit_log WHERE action = 'system.clock_confirm'");
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0]?.user_id).not.toBeNull();
    // Confirmed: the next restart asks nothing.
    await restart(DAY);
    expect(await clock.doubtful()).toBe(false);
  });

  it("started with an earlier date, or restarted after a jump: still doubtful, and it is remembered", async () => {
    await clock.doubtful();
    shift = -DAY;
    await restart(60 * MIN);
    expect(await view()).toMatchObject({ doubtful: true, reason: "back" });
    await clock.save();
    expect((await row()).state).toBe("back");
    shift = 0;
    expect(await clock.doubtful()).toBe(false);
    shift = 2 * DAY;
    expect(await clock.doubtful()).toBe(true);
    await clock.save();
    // The time kept is the one known for sure, not the wrong one.
    expect((await row()).last_seen_at.getTime()).toBeLessThan(base + passed + MIN);
    await clock.load();
    expect(await view()).toMatchObject({ doubtful: true, reason: "jump" });
  });

  it("first start after the update: the last line of the audit log is the reference", async () => {
    await ownerQuery(t.db, "UPDATE clock_watch SET state = 'new', last_seen_at = $1", [new Date(clock.now() + 2 * DAY)]);
    await clock.load();
    expect(await view()).toMatchObject({ doubtful: true, reason: "back" });
    await clock.save();
    await ownerQuery(t.db, "UPDATE clock_watch SET state = 'new', last_seen_at = $1", [new Date(clock.now() - 40 * DAY)]);
    await clock.load();
    expect(await view()).toMatchObject({ doubtful: false });
  });
});

describe("old backups", () => {
  const file = (kind: "hourly" | "daily", day: string, hour = ""): BackupFile => {
    const name = `alyassir-${kind}-${day}${hour ? `-${hour}00` : ""}.dump`;
    return { id: name, name, kind, place: "drive", at: `${day}T00:00:00.000Z`, sizeBytes: 1, checked: true, locked: false, path: `/nowhere/${name}`, day };
  };

  it("with a date years ahead, the newest 24 hourly and 7 daily backups still stay", () => {
    const hourly = Array.from({ length: 30 }, (_, i) => file("hourly", `2026-10-${String((i % 15) + 1).padStart(2, "0")}`, i < 15 ? "09" : "10"));
    const daily = Array.from({ length: 10 }, (_, i) => file("daily", `2026-10-${String(i + 1).padStart(2, "0")}`));
    const removed = cleanOld([...hourly, ...daily], "2031-01-01");
    expect(removed.filter((n) => n.includes("hourly"))).toHaveLength(6);
    expect(removed.filter((n) => n.includes("daily")).sort()).toEqual(["alyassir-daily-2026-10-01.dump", "alyassir-daily-2026-10-02.dump", "alyassir-daily-2026-10-03.dump"]);
    expect(removed).toContain("alyassir-hourly-2026-10-01-0900.dump");
  });
});
