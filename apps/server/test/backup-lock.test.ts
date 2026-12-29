/**
 * Owner decisions 29/12/2026 on a real PostgreSQL: one code locks every backup (and a wrong code, a
 * changed or cut file are refused with nothing touched), and the backups look after themselves (test
 * restore, USB key that stays plugged in, weekly report, space, the manager's weekly look).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, atLocal, businessDay, localClock, makeBackupCode, normalizeBackupCode } from "@alyassir/domain";
import type { BackupCodeDto, BackupFileDto, BackupsDto, DriveStateDto, UsbStateDto } from "@alyassir/shared";
import { BackupJobs } from "../src/backups/backup-jobs";
import { BackupsService } from "../src/backups/backups.service";
import { newBackupCode, readBackupCode, writeBackupCode } from "../src/backups/code-store";
import { isLockedFile, lockFile, opensWith, unlockFile } from "../src/backups/lock";
import { sha256File, writeFingerprint } from "../src/backups/pg";
import { UsbService } from "../src/backups/usb.service";
import { WatchService } from "../src/backups/watch.service";
import { MANAGER, createEmployee, ownerQuery, startApp, type TestApp } from "./harness";
import { createClient } from "./fixtures";

const OTHER = makeBackupCode(Array.from({ length: 28 }, () => 7));

describe("the locked file", () => {
  const dir = mkdtempSync(join(tmpdir(), "alyassir-lock-"));
  const code = newBackupCode();
  const plain = join(dir, "a.dump");
  const locked = join(dir, "a.dump.enc");
  // Larger than one read, so the content goes through in several pieces.
  const content = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i % 97 === 0 ? 65 : (i * 31) % 256)));

  it("gives back exactly the same content, only with its code", async () => {
    writeFileSync(plain, content);
    const done = await lockFile(plain, locked, code, await sha256File(plain));
    expect(done).toEqual({ sizeBytes: statSync(locked).size, sha256: await sha256File(locked) });
    expect(readFileSync(`${locked}.sha256`, "utf8")).toContain(done.sha256);
    expect(readFileSync(locked).includes(content.subarray(0, 64))).toBe(false);
    expect([await isLockedFile(locked), await isLockedFile(plain)]).toEqual([true, false]);
    const back = join(dir, "back.dump");
    expect(await unlockFile(locked, back, code)).toBe(await sha256File(plain));
    expect(readFileSync(back).equals(content)).toBe(true);
    expect([await opensWith(locked, code), await opensWith(locked, OTHER)]).toEqual([true, false]);
    const no = join(dir, "no.dump");
    await expect(unlockFile(locked, no, OTHER)).rejects.toMatchObject({ reason: "code" });
    expect(existsSync(no)).toBe(false);
  });

  it("two backups never look the same, and nothing half-done is left", async () => {
    const second = join(dir, "b.dump.enc");
    await lockFile(plain, second, code, await sha256File(plain));
    expect(readFileSync(second).subarray(8).equals(readFileSync(locked).subarray(8))).toBe(false);
    await expect(lockFile(plain, join(dir, "c.dump.enc"), code, "0".repeat(64))).rejects.toThrow();
    expect(readdirSync(dir).filter((n) => n.startsWith("c.") || n.endsWith(".part"))).toEqual([]);
  });

  it("one changed byte anywhere, or a cut file, is noticed and leaves nothing", async () => {
    const good = readFileSync(locked);
    const bad = join(dir, "bad.dump.enc");
    const out = join(dir, "bad.dump");
    for (const at of [0, 10, 27, 33, 44, 150_000, good.length - 1]) {
      const copy = Buffer.from(good);
      copy[at] = (copy[at] as number) ^ 1;
      writeFileSync(bad, copy);
      await expect(unlockFile(bad, out, code), `byte ${at}`).rejects.toHaveProperty("reason");
      expect(existsSync(out)).toBe(false);
    }
    for (const size of [0, 20, 60, 100_000, good.length - 1]) {
      writeFileSync(bad, good.subarray(0, size));
      await expect(unlockFile(bad, out, code), `size ${size}`).rejects.toMatchObject({ reason: "damaged" });
      expect(existsSync(out)).toBe(false);
    }
  });

  it("the code is kept in a file of its own; a damaged one counts as no code", () => {
    const file = join(dir, "secrets", "backup-key.json");
    expect(readBackupCode(file)).toBeNull();
    writeBackupCode(file, { code, createdAt: "2026-12-29T10:00:00.000Z", activeSince: null });
    expect(readBackupCode(file)).toEqual({ code, createdAt: "2026-12-29T10:00:00.000Z", activeSince: null });
    expect(readdirSync(join(dir, "secrets"))).toEqual(["backup-key.json"]);
    writeFileSync(file, "{ cut");
    expect(readBackupCode(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ code: `${code.slice(0, 29)}x` }));
    expect(readBackupCode(file)).toBeNull();
    expect(normalizeBackupCode(newBackupCode())).toMatch(/^\d{30}$/);
  });
});

let t: TestApp;
let manager: string;
let drive: string;
let service: BackupsService;
let usb: UsbService;
let watch: WatchService;
let code = "";
const cfg = () => service.config as NonNullable<BackupsService["config"]>;
const post = (path: string, body: unknown = {}, token = manager) => t.call("POST", path, { token, body });
const list = async (): Promise<BackupsDto> => (await t.call("GET", "/api/backups", { token: manager })).body;
const manual = (dto: BackupsDto): BackupFileDto[] => dto.files.filter((f) => f.kind === "manual");
const restore = (f: BackupFileDto) => post(`/api/backups/${f.id}/restore`, { password: MANAGER.password });
const signIn = async () => (manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken);
const messages = async (event: string) =>
  (await ownerQuery(t.db, "SELECT m.body FROM messages m JOIN message_threads th ON th.id = m.thread_id WHERE th.subject = $1 ORDER BY m.created_at", [`system:${event}`])).rows.map(
    (r) => (JSON.parse(String(r.body)) as { params: Record<string, unknown> }).params,
  );
const left = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
/** This month's USB copy done, so nothing blocks whatever the date. */
const usbDone = async () => {
  await ownerQuery(
    t.db,
    `INSERT INTO usb_backup_gates (month, due_on, remind_from, block_from, done_at) VALUES ($1, current_date, now(), now() + interval '20 days', now())
     ON CONFLICT (month) DO UPDATE SET done_at = now()`,
    [localClock(new Date()).day.slice(0, 7)],
  );
  await usb.refresh();
};

beforeAll(async () => {
  t = await startApp({ backup: true });
  await signIn();
  service = t.app.get(BackupsService);
  usb = t.app.get(UsbService);
  watch = t.app.get(WatchService);
  drive = mkdtempSync(join(tmpdir(), "alyassir-drive-"));
  mkdirSync(cfg().usbTestDir ?? "", { recursive: true });
  await usbDone();
  expect((await t.call("PUT", "/api/backups/folder", { token: manager, body: { path: drive } })).status).toBe(200);
  await createClient(t, manager, { fullName: "Karim AVANT" });
});
afterAll(async () => t.close());

describe("one code locks every backup", () => {
  it("only the manager, with his password, sees the code; until he typed its last digits nothing is locked", async () => {
    await createEmployee(t, manager, "nocode");
    const emp = (await t.login("nocode", "secret1")).accessToken;
    for (const path of ["code", "code/confirm", "code/use"]) expect((await post(`/api/backups/${path}`, {}, emp)).status).toBe(403);
    expect((await list()).code).toEqual({ state: "none", since: null, unlocked: 0 });
    expect((await post("/api/backups/code/confirm", { last: "12345" })).body.code).toBe("BACKUP_CODE_MISSING");
    expect((await post("/api/backups/code", { password: "wrong" })).body.code).toBe("WRONG_PASSWORD");
    const made = (await post("/api/backups/code", { password: MANAGER.password })).body as BackupCodeDto;
    expect(made.active).toBe(false);
    code = normalizeBackupCode(made.code) as string;
    expect(code).toMatch(/^\d{30}$/);
    const first = (await post("/api/backups")).body as BackupsDto;
    expect(first.code).toMatchObject({ state: "pending", unlocked: 1 });
    expect(manual(first)[0]).toMatchObject({ locked: false });
    // Asked again: the same code.
    expect((await post("/api/backups/code", { password: MANAGER.password })).body.code).toBe(made.code);
    const wrong = String((Number(code.slice(-5)) + 1) % 100_000).padStart(5, "0");
    expect((await post("/api/backups/code/confirm", { last: wrong })).body.code).toBe("BACKUP_CODE_WRONG");
    expect((await list()).code.state).toBe("pending");
    const on = await post("/api/backups/code/confirm", { last: code.slice(-5) });
    expect(on.status).toBe(200);
    expect(on.body.code.state).toBe("active");
  });

  it("new backups are locked, and no readable copy is left", async () => {
    const f = manual((await post("/api/backups")).body as BackupsDto)[0] as BackupFileDto;
    expect(f).toMatchObject({ locked: true, checked: true, place: "drive" });
    expect(f.name).toMatch(/\.dump\.enc$/);
    const bytes = readFileSync(join(drive, "manual", f.name));
    expect(bytes.subarray(0, 8).toString()).toBe("ALYBAK01");
    expect(bytes.includes("PGDMP")).toBe(false);
    expect(left(join(cfg().internalDir, "work"))).toEqual([]);
  });

  it("the older backups are locked one by one, keep their time, and lose the readable file", async () => {
    const old = manual(await list()).find((f) => !f.locked) as BackupFileDto;
    const path = join(drive, "manual", old.name);
    const time = new Date("2026-12-01T10:00:00Z");
    utimesSync(path, time, time);
    // One that does not match its SHA-256 stays as it is.
    const broken = join(drive, "manual", "alyassir-manual-2026-11-02-100000.dump");
    writeFileSync(broken, "broken");
    writeFingerprint(broken, "0".repeat(64));
    expect(await service.lockOld()).toBe(1);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.sha256`)).toBe(false);
    expect(statSync(`${path}.enc`).mtime.toISOString()).toBe(time.toISOString());
    expect(existsSync(broken)).toBe(true);
    expect(await service.lockOld()).toBe(0);
    expect((await list()).code.unlocked).toBe(1);
    rmSync(broken);
    rmSync(`${broken}.sha256`);
  });

  it("a locked backup is restored without typing anything; the code is still there after it", async () => {
    await createClient(t, manager, { fullName: "Samir APRES" });
    const f = manual(await list()).at(-1) as BackupFileDto;
    expect(f.locked).toBe(true);
    const res = await restore(f);
    expect(res.status).toBe(200);
    expect(res.body.safety).toMatch(/^alyassir-safety-.*\.dump$/);
    await signIn();
    await usbDone();
    const names = ((await t.call("GET", "/api/clients?pageSize=100", { token: manager })).body.items as { fullName: string }[]).map((c) => c.fullName);
    expect(names).toContain("Karim AVANT");
    expect(names).not.toContain("Samir APRES");
    expect((await list()).code.state).toBe("active");
    expect(left(join(cfg().internalDir, "work"))).toEqual([]);
  });

  it("another code, or a changed file, is refused and nothing is touched", async () => {
    const good = manual(await list())[0] as BackupFileDto;
    const plain = join(drive, "x.tmp");
    await unlockFile(join(drive, "manual", good.name), plain, code);
    const foreign = join(drive, "manual", "alyassir-manual-2026-12-02-100000.dump.enc");
    await lockFile(plain, foreign, OTHER, await sha256File(plain));
    rmSync(plain);
    const changed = join(drive, "manual", "alyassir-manual-2026-12-03-100000.dump.enc");
    const bytes = readFileSync(join(drive, "manual", good.name));
    bytes[bytes.length - 100] = (bytes[bytes.length - 100] as number) ^ 1;
    writeFileSync(changed, bytes);
    writeFingerprint(changed, await sha256File(changed));
    const files = (await list()).files;
    const by = (path: string) => files.find((f) => path.endsWith(f.name)) as BackupFileDto;
    const runs = async () => (await ownerQuery(t.db, "SELECT count(*)::int AS n FROM backup_runs")).rows[0]?.n;
    const before = await runs();
    expect((await restore(by(foreign))).body.code).toBe("BACKUP_CODE_WRONG");
    expect((await restore(by(changed))).body.code).toBe("BACKUP_CORRUPT");
    expect(await runs()).toBe(before);
    expect(left(join(cfg().internalDir, "work"))).toEqual([]);
    for (const p of [foreign, changed]) for (const x of [p, `${p}.sha256`]) rmSync(x);
  });

  it("a server that lost the code says so, and takes it back from the paper only", async () => {
    rmSync(cfg().keyFile);
    const dto = await list();
    expect(dto.code.state).toBe("lost");
    expect((await t.call("GET", "/api/backups/status", { token: manager })).body.code).toBe("lost");
    expect((await restore(manual(dto).find((f) => f.locked) as BackupFileDto)).body.code).toBe("BACKUP_CODE_MISSING");
    const use = (typed: string) => post("/api/backups/code/use", { password: MANAGER.password, code: typed });
    expect((await use(code.slice(1))).body.code).toBe("BACKUP_CODE_TYPO");
    expect((await use(OTHER)).body.code).toBe("BACKUP_CODE_WRONG");
    expect((await list()).code.state).toBe("lost");
    const back = await use(code.replace(/(.{5})/g, "$1 "));
    expect(back.status).toBe(200);
    expect(back.body.code.state).toBe("active");
    expect((await use(code)).body.code).toBe("CONFLICT");
  });

  it("the code is nowhere but in its own file: not in the database, not in the answers", async () => {
    const audit = await ownerQuery(t.db, "SELECT string_agg(concat(action, before::text, after::text, reason, entity_id), ' ') AS all FROM audit_log");
    const text = String(audit.rows[0]?.all);
    expect(text).toContain("backup.code_use");
    const formatted = code.replace(/(.{5})(?=.)/g, "$1-");
    const answers = JSON.stringify([await list(), (await t.call("GET", "/api/backups/status", { token: manager })).body, (await t.call("GET", "/api/dashboard", { token: manager })).body]);
    for (const where of [text, answers]) for (const secret of [code, formatted]) expect(where).not.toContain(secret);
    const plain = join(drive, "x.tmp");
    await unlockFile(join(drive, "manual", (manual(await list())[0] as BackupFileDto).name), plain, code);
    expect(readFileSync(plain).includes(code)).toBe(false);
    rmSync(plain);
  });
});

describe("backups that look after themselves", () => {
  // Wednesday 30/12/2026 at 10:00: the test restore is due at any time, somebody is there for the report.
  const wednesday = atLocal("2026-12-30", "10:00");
  beforeAll(async () => void (await ownerQuery(t.db, "UPDATE backup_watch SET report_week = NULL, restore_ok_week = NULL, restore_at = NULL")));

  it("the weekly test really restores the newest backup, apart from the agency's database", async () => {
    await post("/api/backups");
    await watch.run(wednesday);
    const dto = await list();
    expect(dto.restoreTest).toMatchObject({ ok: true, error: null, at: wednesday.toISOString() });
    expect(dto.restoreTest?.file).toMatch(/\.dump\.enc$/);
    expect((await ownerQuery(t.db, "SELECT datname FROM pg_database WHERE datname LIKE $1", [`${t.db.name}%`])).rows).toEqual([{ datname: t.db.name }]);
    expect(left(join(cfg().internalDir, "work"))).toEqual([]);
    expect(await messages("restore_test_failed")).toEqual([]);
  });

  it("one report a week, with what the manager needs", async () => {
    const [report, ...more] = await messages("backup_report");
    expect(more).toEqual([]);
    expect(report).toMatchObject({ testOk: true, locked: true, usbAt: null, quotaBytes: 15_000_000_000 });
    expect(report?.count).toBeGreaterThan(0);
    await watch.run(atLocal("2026-12-31", "10:00"));
    expect(await messages("backup_report")).toHaveLength(1);
    // The next week: another one, on the first working day.
    await watch.run(atLocal("2027-01-03", "10:00"));
    expect(await messages("backup_report")).toHaveLength(1);
    await watch.run(atLocal("2027-01-04", "10:00"));
    expect(await messages("backup_report")).toHaveLength(2);
  });

  it("a backup that cannot be restored: the manager is told, once a day", async () => {
    const f = manual((await post("/api/backups")).body as BackupsDto)[0] as BackupFileDto;
    const path = join(drive, "manual", f.name);
    truncateSync(path, 5000);
    writeFingerprint(path, await sha256File(path));
    await watch.run(atLocal("2027-01-06", "10:00"));
    await watch.run(atLocal("2027-01-06", "11:00"));
    expect(await messages("restore_test_failed")).toEqual([{ file: f.name, error: "BACKUP_CORRUPT" }]);
    expect((await list()).restoreTest).toMatchObject({ ok: false, file: f.name });
    rmSync(path);
    rmSync(`${path}.sha256`);
    await watch.run(atLocal("2027-01-07", "10:00"));
    expect((await list()).restoreTest?.ok).toBe(true);
  });

  it("the space: a message before it is full, once a week", async () => {
    const settings = (await list()).settings;
    const big = join(drive, "manual", "alyassir-manual-2026-12-04-100000.dump");
    writeFileSync(big, "");
    truncateSync(big, 900_000_000);
    const saved = await t.call("PUT", "/api/backups/settings", { token: manager, body: { ...settings, driveQuotaGb: 1 } });
    expect(saved.body.space).toMatchObject({ driveLow: true, quotaBytes: 1_000_000_000 });
    await watch.run(atLocal("2027-01-08", "10:00"));
    await watch.run(atLocal("2027-01-08", "11:00"));
    expect(await messages("backup_space")).toHaveLength(1);
    rmSync(big);
    expect((await t.call("PUT", "/api/backups/settings", { token: manager, body: settings })).body.space.driveLow).toBe(false);
    expect((await t.call("PUT", "/api/backups/settings", { token: manager, body: { ...settings, driveQuotaGb: 0 } })).status).toBe(400);
  });

  it("the key that stays plugged in: a locked copy every day, the month is done, nobody is asked", async () => {
    const key = join(cfg().usbTestDir ?? "", "Alyassir");
    expect((await post("/api/backups/usb/key", { drive: "test" }, (await t.login("nocode", "secret1")).accessToken)).status).toBe(403);
    expect((await t.call("POST", "/api/backups/usb/key", { token: manager, body: { drive: "test" }, remoteAddress: "10.9.8.7" })).body.code).toBe("USB_NOT_AT_SERVER");
    expect(await usb.autoCopy(new Date())).toBe("nothing");
    const state = (await post("/api/backups/usb/key", { drive: "test" })).body as UsbStateDto;
    expect(state).toMatchObject({ canChoose: true, auto: { label: "test TEST", lastAt: null } });

    const month = localClock(new Date()).day.slice(0, 7);
    await ownerQuery(t.db, "UPDATE usb_backup_gates SET done_at = NULL, done_by = NULL, remind_from = now() - interval '2 days', block_from = now() - interval '1 hour' WHERE month = $1", [month]);
    expect(await usb.refresh()).toBe("block");
    const now = new Date();
    expect(await usb.autoCopy(now)).toBe("done");
    expect(usb.blocked).toBe(false);
    const files = () => readdirSync(key).filter((n) => n.startsWith("alyassir-usb-") && !n.endsWith(".sha256"));
    expect(files()).toHaveLength(1);
    expect(files()[0]).toMatch(/\.dump\.enc$/);
    expect(await opensWith(join(key, files()[0] as string), code)).toBe(true);
    const gate = await ownerQuery(t.db, "SELECT done_at, done_by, done_file FROM usb_backup_gates WHERE month = $1", [month]);
    expect(gate.rows[0]).toMatchObject({ done_by: null, done_file: files()[0] });
    expect(await usb.autoCopy(now)).toBe("nothing");
    expect(await usb.autoCopy(new Date(now.getTime() + 86_400_000))).toBe("done");
    expect(files()).toHaveLength(2);
    expect(left(join(cfg().internalDir, "usb-temp"))).toEqual([]);

    // Another key, or none: nothing is written there, no message (the monthly reminder is still in place).
    const marker = join(key, "wakalati-key.json");
    const id = readFileSync(marker, "utf8");
    rmSync(marker);
    expect(await usb.autoCopy(new Date(now.getTime() + 2 * 86_400_000))).toBe("missing");
    expect(files()).toHaveLength(2);
    writeFileSync(marker, id);
    expect(await messages("backup_failed")).toEqual([]);

    expect(((await t.call("DELETE", "/api/backups/usb/key", { token: manager })).body as UsbStateDto).auto).toBeNull();
    expect(await usb.autoCopy(new Date(now.getTime() + 2 * 86_400_000))).toBe("nothing");
  });

  it("the weekly look: an old day or nothing in Google Drive is not good, and stays asked", async () => {
    const today = businessDay(new Date());
    const day = addDays(today, -1);
    // The newest backup old enough to be there: the hourly one of yesterday.
    const file = join(drive, "hourly", day, `alyassir-hourly-${day}-1000.dump`);
    mkdirSync(join(drive, "hourly", day), { recursive: true });
    writeFileSync(file, "x");
    utimesSync(file, atLocal(day, "10:00"), atLocal(day, "10:00"));
    await ownerQuery(t.db, "UPDATE drive_watch SET confirmed_week = NULL, confirmed_at = NULL");
    await ownerQuery(t.db, "UPDATE backup_watch SET since = now() - interval '20 days'");
    const look = async (seen: string | null) => (await post("/api/backups/drive-checked", { day: seen })).body as DriveStateDto;
    expect((await list()).drive).toMatchObject({ late: true });
    expect(await look(null)).toMatchObject({ seenOk: false, seenDay: null, confirmedAt: null, late: true });
    expect(await look(addDays(day, -5))).toMatchObject({ seenOk: false, seenDay: addDays(day, -5), late: true });
    expect(await look(day)).toMatchObject({ seenOk: true, seenDay: day, confirmDue: false, late: false });
    rmSync(join(drive, "hourly"), { recursive: true });
  });

  it("the schedule does all of it by itself, and nothing readable reaches the Google Drive folder", async () => {
    await post("/api/backups/usb/key", { drive: "test" });
    await ownerQuery(t.db, "UPDATE backup_watch SET restore_ok_week = NULL, restore_at = NULL");
    await t.app.get(BackupJobs).run(atLocal("2027-01-13", "10:00"));
    expect(left(join(drive, "hourly", "2027-01-13")).filter((n) => !n.endsWith(".sha256"))).toEqual(["alyassir-hourly-2027-01-13-1000.dump.enc"]);
    expect(left(join(drive, "2027-01")).filter((n) => !n.endsWith(".sha256"))).toEqual(["alyassir-daily-2027-01-12.dump.enc"]);
    const dto = await list();
    expect(dto.files.filter((f) => f.place === "drive" && !f.locked)).toEqual([]);
    expect(dto.restoreTest?.ok).toBe(true);
    const runs = await ownerQuery(t.db, "SELECT count(*)::int AS n FROM backup_runs WHERE kind = 'usb' AND slot = 'auto:2027-01-12' AND status = 'ok'");
    expect(runs.rows[0]?.n).toBe(1);
  });
});
