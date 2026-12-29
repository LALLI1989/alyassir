import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, statSync, statfsSync, utimesSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { schema, type BackupKind } from "@alyassir/db";
import {
  LOCKED_SUFFIX,
  UPLOAD_TIME_MS,
  backupFileName,
  businessDay,
  hourlySlot,
  isWorkingDay,
  localClock,
  spaceIsLow,
  type WorkHours,
} from "@alyassir/domain";
import type { BackupSettings, BackupSpaceDto, BackupStatusDto, BackupsDto, DriveStateDto, RestoreTestDto } from "@alyassir/shared";
import { AuditService } from "../audit/audit.service";
import { verifyPassword } from "../auth/passwords";
import { ClockService } from "../clock/clock.service";
import type { AuthUser, RequestContext } from "../common/context";
import { ApiException } from "../common/errors";
import type { BackupConfig } from "../config";
import { DatabaseService } from "../database.service";
import { BACKUP_CONFIG } from "./backup-config";
import { BackupCodeService } from "./code.service";
import { DriveService } from "./drive.service";
import { MessagesService } from "../messages/messages.service";
import { messageManager } from "../money/payments.service";
import { RealtimeService } from "../realtime/realtime.service";
import { cleanOld, folderFor, folderProblem, listBackups, removeBackup, verifyBackup, type BackupFile } from "./files";
import { LockedFileError, lockFile, unlockFile } from "./lock";
import { dumpDatabase, dumpMigrations, knownMigrations, restoreDatabase, sha256File, testRestore } from "./pg";

export interface TakenBackup {
  runId: string;
  path: string;
  name: string;
  sha256: string;
  sizeBytes: number;
}

const hhmm = (t: string) => t.slice(0, 5);
const GB = 1_000_000_000;
/** The error for a log or a message: the code of an API error, or its text. */
export const errorText = (error: unknown): string => (error instanceof ApiException ? error.code : error instanceof Error ? error.message : String(error));

/**
 * Backups and restore (SPEC 20, 20.1). One backup at a time; while a restore runs, the whole API
 * answers RESTORING (the "service stop" of SPEC 20) and nothing else touches the database.
 */
@Injectable()
export class BackupsService {
  private readonly logger = new Logger("Backups");
  private queue: Promise<unknown> = Promise.resolve();
  private busy = false;
  private restoringNow = false;

  constructor(
    @Inject(BACKUP_CONFIG) readonly config: BackupConfig | null,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(MessagesService) private readonly messages: MessagesService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(DriveService) private readonly drive: DriveService,
    @Inject(ClockService) private readonly clock: ClockService,
    @Inject(BackupCodeService) private readonly code: BackupCodeService,
  ) {}

  get enabled(): boolean {
    return this.config !== null;
  }

  get restoring(): boolean {
    return this.restoringNow;
  }

  private cfg(): BackupConfig {
    if (!this.config) throw new ApiException("BACKUPS_UNAVAILABLE");
    return this.config;
  }

  /** One backup or restore at a time, in order. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      this.busy = true;
      try {
        return await fn();
      } finally {
        this.busy = false;
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  async settings(): Promise<BackupSettings & { dir: string }> {
    const [s] = await this.database.db.select().from(schema.agencySettings).where(eq(schema.agencySettings.id, 1));
    if (!s) throw new ApiException("INTERNAL");
    return { workDays: [...s.workDays].sort(), workStart: hhmm(s.workStart), workEnd: hhmm(s.workEnd), usbTime: hhmm(s.usbTime), driveQuotaGb: s.driveQuotaGb, dir: s.backupDir };
  }

  async workHours(): Promise<WorkHours & { usbTime: string }> {
    const s = await this.settings();
    return { days: s.workDays, start: s.workStart, end: s.workEnd, usbTime: s.usbTime };
  }

  async updateSettings(ctx: RequestContext, input: BackupSettings): Promise<BackupsDto> {
    const before = await this.settings();
    await this.database.db.transaction(async (tx) => {
      await tx
        .update(schema.agencySettings)
        .set({ workDays: input.workDays, workStart: input.workStart, workEnd: input.workEnd, usbTime: input.usbTime, driveQuotaGb: input.driveQuotaGb, updatedAt: new Date() })
        .where(eq(schema.agencySettings.id, 1));
      const { dir: _d, ...old } = before;
      await this.audit.record(tx, ctx, { action: "backup.settings", entityType: "settings", entityId: "backups", before: old, after: input });
    });
    this.spaceSeen = null;
    this.realtime.notifyAll("backups");
    return this.list();
  }

  /** Changes the Google Drive folder; the server first checks it can write there. */
  async setDir(ctx: RequestContext, path: string): Promise<BackupsDto> {
    this.cfg();
    if (!isAbsolute(path)) throw new ApiException("BACKUP_DIR_UNUSABLE", { fields: { path: "folder_absolute" } });
    const dir = resolve(path);
    const problem = folderProblem(dir);
    if (problem) throw new ApiException("BACKUP_DIR_UNUSABLE", { fields: { path: `folder_${problem}` } });
    const before = (await this.settings()).dir;
    await this.database.db.transaction(async (tx) => {
      await tx.update(schema.agencySettings).set({ backupDir: dir, updatedAt: new Date() }).where(eq(schema.agencySettings.id, 1));
      await this.audit.record(tx, ctx, { action: "backup.folder", entityType: "settings", entityId: "backups", before: { dir: before }, after: { dir } });
    });
    this.spaceSeen = null;
    this.realtime.notifyAll("backups");
    return this.list();
  }

  private async files(): Promise<BackupFile[]> {
    const cfg = this.cfg();
    const dir = (await this.settings()).dir;
    return listBackups(folderProblem(dir) === null ? dir : "", cfg.internalDir);
  }

  /** Where a readable copy lives for a moment: on the server's own disk, in its protected folder. */
  private workFile(): string {
    const dir = join(this.cfg().internalDir, "work");
    mkdirSync(dir, { recursive: true });
    return join(dir, `${randomUUID()}.dump`);
  }

  /** At start-up: nothing readable stays from a backup or a restore cut in the middle. */
  clearWork(): void {
    if (this.config) for (const dir of ["work", "usb-temp"]) rmSync(join(this.config.internalDir, dir), { recursive: true, force: true });
  }

  private spaceSeen: { at: number; value: BackupSpaceDto } | null = null;

  /** The Google space used by the backups and the free space of the server's disks (measured again after 10 minutes). */
  async space(files?: BackupFile[]): Promise<BackupSpaceDto> {
    if (!files && this.spaceSeen && performance.now() - this.spaceSeen.at < 600_000) return this.spaceSeen.value;
    const { dir, driveQuotaGb } = await this.settings();
    const usedBytes = (files ?? (await this.files())).reduce((sum, f) => (f.place === "drive" ? sum + f.sizeBytes : sum), 0);
    let freeBytes: number | null = null;
    for (const place of [this.cfg().internalDir, dir]) {
      try {
        const s = statfsSync(place);
        freeBytes = Math.min(freeBytes ?? Infinity, Number(s.bavail) * Number(s.bsize));
      } catch {
        // The folder is missing: said elsewhere (dirProblem).
      }
    }
    const quotaBytes = driveQuotaGb * GB;
    const low = spaceIsLow({ usedBytes, quotaBytes, freeBytes });
    const value = { usedBytes, quotaBytes, freeBytes, driveLow: low.drive, diskLow: low.disk };
    this.spaceSeen = { at: performance.now(), value };
    return value;
  }

  private async lastTest(): Promise<RestoreTestDto | null> {
    const [w] = await this.database.db.select().from(schema.backupWatch).where(eq(schema.backupWatch.id, 1));
    return w?.restoreAt ? { at: w.restoreAt.toISOString(), ok: w.restoreOk === true, file: w.restoreFile, error: w.restoreError } : null;
  }

  async list(): Promise<BackupsDto> {
    const s = await this.settings();
    const { dir, ...settings } = s;
    const drive = await this.drive.state();
    if (!this.config) {
      return { enabled: false, dir, dirProblem: null, lastOkAt: null, lastError: null, running: false, settings, files: [], drive, code: { state: "none", since: null, unlocked: 0 }, space: null, restoreTest: null };
    }
    const [ok] = await this.database.db
      .select({ at: schema.backupRuns.finishedAt })
      .from(schema.backupRuns)
      .where(eq(schema.backupRuns.status, "ok"))
      .orderBy(desc(schema.backupRuns.finishedAt))
      .limit(1);
    const [last] = await this.database.db.select().from(schema.backupRuns).orderBy(desc(schema.backupRuns.startedAt)).limit(1);
    const files = await this.files();
    return {
      enabled: true,
      dir,
      dirProblem: folderProblem(dir),
      lastOkAt: ok?.at ? ok.at.toISOString() : null,
      lastError: last?.status === "failed" ? last.error : null,
      running: this.busy,
      settings,
      files: files.map(({ path: _p, day: _d, ...f }) => f),
      drive,
      code: { ...(await this.code.state()), unlocked: files.filter((f) => f.place === "drive" && !f.locked).length },
      space: await this.space(files),
      restoreTest: await this.lastTest(),
    };
  }

  /** For the manager's dashboard: late when the folder is unusable or no good backup for 2 hours of work. */
  async status(now = new Date()): Promise<BackupStatusDto> {
    const drive = await this.drive.state(now);
    if (!this.config) return { enabled: false, drive, lastOkAt: null, late: false, dirProblem: null, code: "none", space: null, restoreTest: null };
    const s = await this.settings();
    const problem = folderProblem(s.dir);
    const [ok] = await this.database.db
      .select({ at: schema.backupRuns.finishedAt })
      .from(schema.backupRuns)
      .where(and(eq(schema.backupRuns.status, "ok"), inArray(schema.backupRuns.kind, ["hourly", "daily", "manual"])))
      .orderBy(desc(schema.backupRuns.finishedAt))
      .limit(1);
    const wh = { days: s.workDays, start: s.workStart, end: s.workEnd };
    const working = hourlySlot(now, wh) !== null && isWorkingDay(localClock(now).day, wh);
    const old = !ok?.at || now.getTime() - ok.at.getTime() > 2 * 3_600_000;
    return {
      enabled: true,
      drive,
      lastOkAt: ok?.at ? ok.at.toISOString() : null,
      late: problem !== null || (working && old),
      dirProblem: problem,
      code: (await this.code.state()).state,
      space: await this.space(),
      restoreTest: await this.lastTest(),
    };
  }

  /**
   * Takes a backup now. Scheduled kinds use a period ("slot") taken once: a second call for the
   * same period does nothing and returns null.
   */
  async take(kind: BackupKind, slot: string, requestedBy: string | null, now = new Date(), targetDir?: string): Promise<TakenBackup | null> {
    const cfg = this.cfg();
    if (this.restoringNow && kind !== "safety") throw new ApiException("RESTORING");
    const run = async (): Promise<TakenBackup | null> => {
      const db = this.database.db;
      let dir = targetDir;
      if (!dir) {
        if (kind === "safety") dir = join(cfg.internalDir, "safety");
        else {
          const driveDir = (await this.settings()).dir;
          const problem = folderProblem(driveDir);
          if (problem) {
            await this.warnFolder(problem, driveDir, now);
            throw new ApiException("BACKUP_DIR_UNUSABLE", { fields: { path: `folder_${problem}` } });
          }
          dir = folderFor(driveDir, kind === "usb" ? "manual" : kind, kind === "daily" ? slot : localClock(now).day);
        }
      }
      const [row] = await db
        .insert(schema.backupRuns)
        .values({ kind, slot, requestedBy })
        .onConflictDoNothing()
        .returning({ id: schema.backupRuns.id });
      if (!row) return null;
      try {
        mkdirSync(dir, { recursive: true });
        // Locked as soon as the manager has the code; the safety copies stay on the server, readable.
        const code = kind === "safety" ? null : this.code.active();
        const nameAt = (at: Date) => (kind === "daily" ? `alyassir-daily-${slot}.dump` : backupFileName(kind, at)) + (code ? LOCKED_SUFFIX : "");
        let name = nameAt(now);
        // Two copies in the same second (two restores in a row) never overwrite each other.
        for (let s = 1; kind !== "daily" && kind !== "hourly" && existsSync(join(dir, name)) && s < 60; s++) name = nameAt(new Date(now.getTime() + s * 1000));
        const path = join(dir, name);
        const done = code ? await this.dumpLocked(cfg, path, code) : await dumpDatabase(cfg, path);
        await db
          .update(schema.backupRuns)
          .set({ status: "ok", fileName: name, sizeBytes: done.sizeBytes, sha256: done.sha256, finishedAt: new Date() })
          .where(eq(schema.backupRuns.id, row.id));
        if (kind === "hourly" || kind === "daily") this.cleanUp(now);
        this.realtime.notifyAll("backups");
        return { runId: row.id, path, name, ...done };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.failed(row.id, kind, message || "backup failed");
        throw error instanceof ApiException ? error : new ApiException("BACKUP_FAILED", { message });
      }
    };
    return kind === "safety" ? run() : this.exclusive(run);
  }

  /** The readable dump stays on the server; only the locked file goes to `path`. */
  private async dumpLocked(cfg: BackupConfig, path: string, code: string): Promise<{ sizeBytes: number; sha256: string }> {
    const plain = this.workFile();
    try {
      return await lockFile(plain, path, code, (await dumpDatabase(cfg, plain)).sha256);
    } finally {
      removeBackup(plain);
    }
  }

  /** A backup that could not be locked is left alone for an hour. */
  private readonly lockAgain = new Map<string, number>();

  /**
   * Locks the backups of the Google Drive folder taken before the code (owner decision 29/12/2026), one
   * by one, newest first, for about `maxMs`. The readable file goes only once the locked one gave back
   * exactly the same content. Returns how many were locked.
   */
  async lockOld(maxMs = 20_000): Promise<number> {
    const code = this.code.active();
    if (!code) return 0;
    await this.code.remember();
    const start = performance.now();
    const done: string[] = [];
    for (const f of await this.files()) {
      if (f.place !== "drive" || f.locked || (this.lockAgain.get(f.path) ?? 0) > start) continue;
      if (performance.now() - start > maxMs) break;
      try {
        await this.exclusive(async () => {
          if ((await verifyBackup(f.path)) === false) throw new Error("it does not match its SHA-256");
          const { atime, mtime } = statSync(f.path);
          const target = f.path + LOCKED_SUFFIX;
          await lockFile(f.path, target, code, await sha256File(f.path));
          utimesSync(target, atime, mtime);
          removeBackup(f.path);
        });
        done.push(f.name);
      } catch (error) {
        this.lockAgain.set(f.path, start + 3_600_000);
        this.logger.warn(`${f.name} is not locked: ${errorText(error)}`);
      }
    }
    if (done.length) {
      await this.database.db.insert(schema.auditLog).values({ userId: null, action: "backup.lock_old", entityType: "backup", entityId: "code", after: { files: done }, device: "server" });
      this.realtime.notifyAll("backups");
    }
    return done.length;
  }

  /** The backup as a file PostgreSQL can read: itself, or its content opened with the code while `fn` runs. */
  private async withReadable<T>(f: BackupFile, fn: (path: string) => Promise<T>): Promise<T> {
    if ((await verifyBackup(f.path)) === false) throw new ApiException("BACKUP_CORRUPT");
    if (!f.locked) return fn(f.path);
    const code = this.code.active();
    if (!code) throw new ApiException("BACKUP_CODE_MISSING");
    const plain = this.workFile();
    try {
      await unlockFile(f.path, plain, code).catch((error: unknown) => {
        if (!(error instanceof LockedFileError)) throw error;
        throw new ApiException(error.reason === "code" ? "BACKUP_CODE_WRONG" : "BACKUP_CORRUPT");
      });
      return await fn(plain);
    } finally {
      rmSync(plain, { force: true });
    }
  }

  /** The newest backup of the Google Drive folder, really restored in a separate database (null: no backup yet). */
  async testRestore(): Promise<{ file: string; error: string | null } | null> {
    const cfg = this.cfg();
    const f = (await this.files()).find((x) => x.place === "drive");
    if (!f) return null;
    try {
      await this.withReadable(f, (path) => this.exclusive(() => testRestore(cfg, path)));
      return { file: f.name, error: null };
    } catch (error) {
      return { file: f.name, error: errorText(error) };
    }
  }

  /** The code of an earlier page; it must open the newest locked backup, if there is one. */
  async useCode(ctx: RequestContext, user: AuthUser, password: string, typed: string): Promise<BackupsDto> {
    const sample = (await this.files()).find((f) => f.locked);
    await this.code.use(ctx, user, password, typed, sample?.path ?? null);
    return this.list();
  }

  /** What the manager saw at drive.google.com, against the newest backup old enough to be there. */
  async driveChecked(ctx: RequestContext, user: AuthUser, day: string | null, now = new Date()): Promise<DriveStateDto> {
    const uploaded = this.config ? (await this.files()).filter((f) => f.place === "drive" && now.getTime() - Date.parse(f.at) >= UPLOAD_TIME_MS) : [];
    // He is asked for the last folder of "hourly"; before the first hourly backup, any of them counts.
    const hourly = uploaded.filter((f) => f.kind === "hourly");
    const expected = (hourly.length ? hourly : uploaded).reduce<string | null>((max, f) => (f.day && (max === null || f.day > max) ? f.day : max), null);
    return this.drive.confirm(ctx, user, { day, expected }, now);
  }

  /** The Google Drive folder cannot be used: the manager is told once per hour, not every minute. */
  private warnedFolder = "";
  private async warnFolder(problem: string, dir: string, now: Date): Promise<void> {
    const key = `${problem}:${now.toISOString().slice(0, 13)}`;
    if (this.warnedFolder === key) return;
    this.warnedFolder = key;
    this.logger.error(`Backup folder ${problem}: ${dir}`);
    await this.database.db.transaction((tx) => messageManager(this.messages, tx, "backup_failed", { kind: "folder", error: `${problem}: ${dir}` }));
    this.realtime.notifyAll("backups");
  }

  private async failed(runId: string, kind: BackupKind, error: string): Promise<void> {
    const db = this.database.db;
    this.logger.error(`Backup (${kind}) failed: ${error}`);
    // Tell the manager once per series of failures (not every hour).
    const [previous] = await db
      .select({ status: schema.backupRuns.status })
      .from(schema.backupRuns)
      .where(and(sql`${schema.backupRuns.id} <> ${runId}`, sql`${schema.backupRuns.status} <> 'running'`))
      .orderBy(desc(schema.backupRuns.startedAt))
      .limit(1);
    await db.update(schema.backupRuns).set({ status: "failed", error: error.slice(0, 2000), finishedAt: new Date() }).where(eq(schema.backupRuns.id, runId));
    if (previous?.status !== "failed") {
      await db.transaction((tx) => messageManager(this.messages, tx, "backup_failed", { kind, error: error.slice(0, 500) }));
    }
    this.realtime.notifyAll("backups");
  }

  private cleanUp(now: Date): void {
    void this.clock
      .doubtful()
      // With a clock months ahead every backup would look old (28/12/2026).
      .then((doubtful) => (doubtful ? [] : this.files()))
      .then((files) => {
        const removed = cleanOld(files, businessDay(now));
        if (removed.length) this.logger.log(`Old backups removed: ${removed.join(", ")}`);
      })
      .catch((e: unknown) => this.logger.warn(`Cleaning old backups: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** A backup left "running" by a stop of the server is marked failed (it can be taken again). */
  async markInterrupted(olderThanMinutes: number): Promise<void> {
    await this.database.db
      .update(schema.backupRuns)
      .set({ status: "failed", error: "interrupted", finishedAt: new Date() })
      .where(and(eq(schema.backupRuns.status, "running"), lt(schema.backupRuns.startedAt, new Date(Date.now() - olderThanMinutes * 60_000))));
  }

  async takeManual(ctx: RequestContext, user: AuthUser): Promise<BackupsDto> {
    const now = new Date();
    const taken = await this.take("manual", now.toISOString(), user.id, now);
    if (taken) await this.audit.record(this.database.db, ctx, { action: "backup.manual", entityType: "backup", entityId: taken.name, after: { file: taken.name, sha256: taken.sha256 } });
    return this.list();
  }

  private async find(id: string): Promise<BackupFile> {
    const f = (await this.files()).find((x) => x.id === id);
    if (!f) throw new ApiException("NOT_FOUND");
    return f;
  }

  async remove(ctx: RequestContext, id: string): Promise<BackupsDto> {
    const f = await this.find(id);
    removeBackup(f.path);
    await this.audit.record(this.database.db, ctx, { action: "backup.delete", entityType: "backup", entityId: f.name, before: { file: f.name, kind: f.kind, at: f.at } });
    this.realtime.notifyAll("backups");
    return this.list();
  }

  /**
   * Restore (SPEC 20): explicit confirmation (the manager's password), the API stops serving,
   * a safety copy of the current state, the restore, the compatibility check (migrations), back
   * to work, audit. Any failure goes back to the safety copy: no data is lost.
   */
  async restore(ctx: RequestContext, user: AuthUser, id: string, password: string): Promise<{ restored: string; safety: string }> {
    const cfg = this.cfg();
    const [me] = await this.database.db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, user.id));
    if (!me || !(await verifyPassword(me.hash, password))) throw new ApiException("WRONG_PASSWORD");
    const f = await this.find(id);
    return this.withReadable(f, (path) => this.restoreFrom(ctx, user, cfg, f, path));
  }

  private async restoreFrom(ctx: RequestContext, user: AuthUser, cfg: BackupConfig, f: BackupFile, path: string): Promise<{ restored: string; safety: string }> {
    let versions: string[];
    try {
      versions = await dumpMigrations(cfg, path);
    } catch {
      throw new ApiException("BACKUP_CORRUPT");
    }
    const known = new Set(knownMigrations());
    if (versions.length === 0) throw new ApiException("BACKUP_CORRUPT");
    if (versions.some((v) => !known.has(v))) throw new ApiException("BACKUP_NEWER");

    return this.exclusive(async () => {
      // Locked, or removed as too old, while this restore waited its turn: nothing has been touched yet.
      if (!existsSync(path)) throw new ApiException("NOT_FOUND");
      this.restoringNow = true;
      this.realtime.notifyAll("backups");
      const safetyAt = new Date();
      let safety: TakenBackup | null = null;
      try {
        safety = await this.take("safety", safetyAt.toISOString(), user.id, safetyAt);
        if (!safety) throw new ApiException("RESTORE_FAILED");
        try {
          await restoreDatabase(cfg, path);
        } catch (error) {
          this.logger.error(`Restore of ${f.name} failed, going back to ${safety.name}: ${error instanceof Error ? error.message : String(error)}`);
          await restoreDatabase(cfg, safety.path);
          throw new ApiException("RESTORE_FAILED");
        }
        // The restored database does not know what happened after its backup: write it down.
        const db = this.database.db;
        await this.clock.save();
        await this.code.remember();
        await db.update(schema.backupRuns).set({ status: "failed", error: "interrupted", finishedAt: new Date() }).where(eq(schema.backupRuns.status, "running"));
        await db
          .insert(schema.backupRuns)
          .values({ kind: "safety", slot: safetyAt.toISOString(), status: "ok", fileName: safety.name, sizeBytes: safety.sizeBytes, sha256: safety.sha256, requestedBy: user.id, startedAt: safetyAt, finishedAt: new Date() })
          .onConflictDoNothing();
        await this.audit.record(db, ctx, {
          action: "backup.restore",
          entityType: "backup",
          entityId: f.name,
          after: { restored: f.name, kind: f.kind, backupAt: f.at, safetyCopy: safety.name },
        });
        this.logger.log(`Database restored from ${f.name} (safety copy ${safety.name})`);
        return { restored: f.name, safety: safety.name };
      } finally {
        this.restoringNow = false;
        for (const topic of ["backups", "settings", "users", "clients", "policies", "payments", "drawer", "accounts"] as const) this.realtime.notifyAll(topic);
      }
    });
  }
}
