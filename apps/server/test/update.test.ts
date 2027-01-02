/**
 * A failed or cut update goes back to the program and the data from before (owner decision
 * 28/12/2026). The Windows part (folders, services) is tested by installer/tests/e2e.ps1.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prunePreUpdate } from "../src/backups/files";
import { dumpDatabase } from "../src/backups/pg";
import type { BackupConfig } from "../src/config";
import { SetupLog } from "../src/setup/log";
import { SetupError } from "../src/setup/steps";
import { clearMarker, markServerStarted, markerPath, readMarker, startedPath, writeMarker } from "../src/setup/update-marker";
import { undoChanges, usedSince } from "../src/setup/upgrade";
import { serviceSid } from "../src/setup/windows";
import { createTestDb, ownerQuery, testBackupConfig, type TestDb } from "./harness";

const log = new SetupLog(null);
let app = "";
let data = "";
beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), "alyassir-update-"));
  data = mkdtempSync(join(tmpdir(), "alyassir-data-"));
  mkdirSync(join(data, "backups"));
});

describe("the marker of an update in progress", () => {
  it("is written whole, read back, and removed at the end", () => {
    expect(readMarker(app)).toBeNull();
    writeMarker(app, { backup: "b.dump", backupAt: "2026-12-28T10:00:00.000Z", db: "changing" });
    expect(readMarker(app)).toEqual({ backup: "b.dump", backupAt: "2026-12-28T10:00:00.000Z", db: "changing" });
    // The installer looks for this word before it calls the helper.
    expect(readFileSync(markerPath(app), "utf8")).toContain('"changing"');
    clearMarker(app, data);
    expect(readMarker(app)).toBeNull();
  });

  it("the installer's empty marker and a damaged one mean: update in progress, nothing changed yet", () => {
    for (const text of ["{}", "", "\0\0\0"]) {
      writeFileSync(markerPath(app), text);
      expect(readMarker(app)).toEqual({});
    }
  });

  it("what a server before 1.0.0 wrote next to the marker is removed too", () => {
    writeFileSync(join(app, "update-started.txt"), "x");
    clearMarker(app, data);
    expect(existsSync(join(app, "update-started.txt"))).toBe(false);
  });

  it("the server says it started only during an update", () => {
    markServerStarted(app, data);
    expect(existsSync(startedPath(data))).toBe(false);
    writeMarker(app, {});
    markServerStarted(app, data);
    expect(existsSync(startedPath(data))).toBe(true);
    clearMarker(app, data);
    expect(existsSync(startedPath(data))).toBe(false);
  });
});

describe("the backups taken before the updates", () => {
  const dump = (name: string) => {
    writeFileSync(join(data, "backups", name), "x");
    writeFileSync(join(data, "backups", `${name}.sha256`), "x");
  };

  it("only the last five stay, and always the one of this update, whatever the clock says", () => {
    const names = ["20260901", "20261001", "20261101", "20261201", "20261215", "20261228", "20270101"].map((d) => `pre-update-${d}-100000.dump`);
    names.forEach(dump);
    dump("alyassir-daily-2026-09-01.dump");
    expect(prunePreUpdate(join(data, "backups"), join(data, "backups", names[0] as string))).toEqual([names[2], names[1]]);
    const left = readdirSync(join(data, "backups")).filter((n) => n.startsWith("pre-update"));
    expect(left.sort()).toEqual([names[0], ...names.slice(3)].flatMap((n) => [n, `${n}.sha256`]));
    expect(existsSync(join(data, "backups", "alyassir-daily-2026-09-01.dump"))).toBe(true);
    expect(prunePreUpdate(join(data, "backups"), null)).toEqual([]);
  });
});

describe("the account of the server", () => {
  it("has the number Windows computes from its name (the known one of TrustedInstaller)", () => {
    expect(serviceSid("TrustedInstaller")).toBe("*S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");
    expect(serviceSid("alyassirserver")).toBe(serviceSid("AlyassirServer"));
  });
});

describe("the database and the service file go back", () => {
  let db: TestDb;
  let cfg: BackupConfig;
  let backup = "";
  let backupAt = "";
  let p: { winswXml: string; dataDir: string };

  beforeAll(async () => {
    db = await createTestDb();
    cfg = testBackupConfig(db);
    mkdirSync(cfg.internalDir, { recursive: true });
    backup = join(cfg.internalDir, "pre-update-20261228-100000.dump");
    backupAt = new Date().toISOString();
    await dumpDatabase(cfg, backup);
  });
  afterAll(() => db.drop());
  beforeEach(() => {
    p = { winswXml: join(app, "AlyassirServer.xml"), dataDir: data };
    writeFileSync(p.winswXml, "new service file");
    writeFileSync(`${p.winswXml}.previous`, "old service file");
  });

  const changing = () => writeMarker(app, { backup, backupAt, db: "changing", service: "changing" });
  const hasNewTable = async () => (await ownerQuery(db, "SELECT to_regclass('half_done') IS NOT NULL AS yes")).rows[0]?.yes;

  it("a half-applied update is undone; the server's account can still connect", async () => {
    await ownerQuery(db, "CREATE TABLE half_done (id int)");
    changing();
    markServerStarted(app, data);
    expect(await undoChanges(log, app, p, cfg)).toBe(true);
    expect(await hasNewTable()).toBe(false);
    expect(readFileSync(p.winswXml, "utf8")).toBe("old service file");
    expect(readMarker(app)).toEqual({ backup, backupAt });
    expect(existsSync(startedPath(data))).toBe(false);
    const c = new Client({ connectionString: db.appUrl });
    await c.connect();
    expect((await c.query("SELECT count(*)::int AS n FROM users")).rows[0].n).toBe(1);
    await c.end();
  });

  it("does nothing the second time, nor when nothing was changed", async () => {
    await ownerQuery(db, "CREATE TABLE half_done (id int)");
    writeMarker(app, { backup, backupAt });
    expect(await undoChanges(log, app, p, cfg)).toBe(true);
    expect(await hasNewTable()).toBe(true);
    expect(readFileSync(p.winswXml, "utf8")).toBe("new service file");
    await ownerQuery(db, "DROP TABLE half_done");
  });

  it("a restore cut in the middle (no database left) starts again", async () => {
    const c = new Client({ connectionString: cfg.superUrl });
    await c.connect();
    await c.query(`DROP DATABASE ${db.name} WITH (FORCE)`);
    await c.end();
    changing();
    expect(await undoChanges(log, app, p, cfg)).toBe(true);
    expect((await ownerQuery(db, "SELECT count(*)::int AS n FROM users")).rows[0]?.n).toBe(1);
  });

  it("what somebody typed after the backup is never replaced by it", async () => {
    expect(await usedSince(db.ownerUrl, backupAt)).toBe(false);
    await ownerQuery(db, "INSERT INTO audit_log (user_id, action) SELECT id, 'auth.login' FROM users LIMIT 1");
    expect(await usedSince(db.ownerUrl, backupAt)).toBe(true);
    await ownerQuery(db, "CREATE TABLE half_done (id int)");
    changing();
    expect(await undoChanges(log, app, p, cfg)).toBe(false);
    expect(await hasNewTable()).toBe(true);
    expect(readMarker(app)?.db).toBe("changing");
    // The same run knows that nobody could work since its own backup.
    expect(await undoChanges(log, app, p, cfg, true)).toBe(true);
    expect(await hasNewTable()).toBe(false);
  });

  it("without its backup file it stops with an error and changes nothing", async () => {
    writeMarker(app, { backup: join(app, "gone.dump"), backupAt, db: "changing" });
    await expect(undoChanges(log, app, p, cfg)).rejects.toThrow(SetupError);
    expect((await ownerQuery(db, "SELECT count(*)::int AS n FROM users")).rows[0]?.n).toBe(1);
  });
});
