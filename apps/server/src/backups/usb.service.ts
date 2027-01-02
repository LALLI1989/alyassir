import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, desc, eq } from "drizzle-orm";
import { schema } from "@alyassir/db";
import { businessDay, dailySlot, localClock, usbCopiesToRemove, usbGateState, usbGateTimes, type UsbGateState } from "@alyassir/domain";
import type { UsbStateDto } from "@alyassir/shared";
import { AuditService } from "../audit/audit.service";
import { ClockService } from "../clock/clock.service";
import { AccessService } from "../common/access.service";
import type { AuthUser, RequestContext } from "../common/context";
import { ApiException } from "../common/errors";
import { DatabaseService, type Tx } from "../database.service";
import { MessagesService } from "../messages/messages.service";
import { messageManager } from "../money/payments.service";
import { RealtimeService } from "../realtime/realtime.service";
import { BackupsService, errorText, type TakenBackup } from "./backups.service";
import { sha256File, writeFingerprint } from "./pg";

const exec = promisify(execFile);
type Gate = typeof schema.usbBackupGates.$inferSelect;
/** On the key that stays plugged in, inside its Alyassir folder: says which key it is. */
const KEY_FILE = "wakalati-key.json";

/** What Windows says about the disks. "usb": the letters on a disk plugged in by USB. */
export interface FoundDisks {
  usb: string[];
  /** Which way answered; empty: none, so external disks cannot be recognised (keys still are). */
  way: string;
  problem: string;
  system: string;
  list: { DeviceID?: string | null; VolumeName?: string | null; FreeSpace?: number | null; DriveType?: number | null }[];
}

/**
 * Keys (Windows type 2) and external disks (owner decision 01/01/2027: Windows calls them fixed disks, type 3,
 * like the one inside the computer; only the USB plug tells them apart). Never the disk of Windows itself.
 */
export function usbDrives(found: FoundDisks): UsbStateDto["drives"] {
  return found.list
    .filter((d) => typeof d.DeviceID === "string" && /^[A-Z]:$/.test(d.DeviceID) && d.DeviceID !== found.system.toUpperCase())
    .filter((d) => d.DriveType === 2 || (d.DriveType === 3 && found.usb.includes(d.DeviceID as string)))
    .filter((d) => Number(d.FreeSpace ?? 0) > 0)
    .map((d) => ({ drive: d.DeviceID as string, label: d.VolumeName ?? "", freeBytes: Number(d.FreeSpace ?? 0) }));
}

/**
 * Two ways to learn which letters are on a USB disk, because the server has few rights (01/01/2027) and Windows
 * may refuse the first: the storage classes (BusType 7 is USB), then the older disk classes. No double quotes:
 * the text goes on a command line.
 */
const DISKS_SCRIPT = `
$ProgressPreference = 'SilentlyContinue'; $ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$usb = @(); $way = ''; $problem = ''
try {
  $space = 'root/Microsoft/Windows/Storage'
  $disks = @(Get-CimInstance -Namespace $space -ClassName MSFT_Disk)
  $parts = @(Get-CimInstance -Namespace $space -ClassName MSFT_Partition | Where-Object { $_.DriveLetter })
  if ($disks.Count -eq 0 -or $parts.Count -eq 0) { throw 'no disk shown' }
  $numbers = @($disks | Where-Object { $_.BusType -eq 7 } | ForEach-Object { $_.Number })
  $usb = @($parts | Where-Object { $numbers -contains $_.DiskNumber } | ForEach-Object { '' + $_.DriveLetter + ':' })
  $way = 'storage'
} catch { $problem = 'storage: ' + $_.Exception.Message }
if (-not $way) {
  try {
    $seen = 0
    foreach ($disk in @(Get-CimInstance Win32_DiskDrive)) {
      $letters = @(Get-CimAssociatedInstance -InputObject $disk -ResultClassName Win32_DiskPartition | ForEach-Object { Get-CimAssociatedInstance -InputObject $_ -ResultClassName Win32_LogicalDisk } | ForEach-Object { $_.DeviceID })
      $seen += $letters.Count
      if ($disk.InterfaceType -eq 'USB' -or $disk.PNPDeviceID -like 'USB*') { $usb += $letters }
    }
    if ($seen -eq 0) { throw 'no disk shown' }
    $way = 'drives'
  } catch { $problem += '; drives: ' + $_.Exception.Message }
}
$list = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2 OR DriveType=3' | Select-Object DeviceID, VolumeName, FreeSpace, DriveType)
@{ usb = @($usb); way = $way; problem = $problem; system = $env:SystemDrive; list = $list } | ConvertTo-Json -Compress -Depth 4`;

/** The request comes from the server computer itself (only there is the USB key). */
export function isServerAddress(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const a = ip.replace(/^::ffff:/, "");
  if (a === "127.0.0.1" || a === "::1") return true;
  return Object.values(networkInterfaces()).some((list) => (list ?? []).some((n) => n.address.replace(/^::ffff:/, "") === a));
}

/**
 * Monthly USB copy (owner decision 29/10/2026, replaces "every Friday" of SPEC 20): first Friday at
 * the USB time a reminder for everyone; from the start of the next working day, if still not done,
 * the application stops on every computer until it is done or skipped with a reason.
 * A key that stays plugged in (chosen once by the manager, 29/12/2026) is copied to every day by the
 * server itself, and each copy counts for its month: nobody has anything to do.
 */
@Injectable()
export class UsbService {
  private readonly logger = new Logger("UsbBackup");
  private cached: { state: UsbGateState; gate: Gate | null; at: number } = { state: "none", gate: null, at: 0 };

  constructor(
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(MessagesService) private readonly messages: MessagesService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(ClockService) private readonly clock: ClockService,
  ) {}

  /** The state used by the guard on every request (refreshed every minute and after each change). */
  get blocked(): boolean {
    return this.backups.enabled && this.cached.state === "block";
  }

  /** Creates this month's gate once its reminder time is reached, then computes the state. */
  async refresh(now = new Date()): Promise<UsbGateState> {
    if (!this.backups.enabled) return "none";
    // A wrong clock must not start or end a month (28/12/2026).
    if (await this.clock.doubtful()) return this.cached.state;
    const month = localClock(now).day.slice(0, 7);
    const wh = await this.backups.workHours();
    const times = usbGateTimes(month, wh, wh.usbTime, now);
    if (now.getTime() >= times.remindFrom.getTime()) {
      await this.database.db
        .insert(schema.usbBackupGates)
        .values({ month, dueOn: times.dueOn, remindFrom: times.remindFrom, blockFrom: times.blockFrom })
        .onConflictDoNothing();
    }
    const [gate] = await this.database.db.select().from(schema.usbBackupGates).where(eq(schema.usbBackupGates.month, month));
    const state = usbGateState(gate ?? null, now);
    const changed = state !== this.cached.state;
    this.cached = { state, gate: gate ?? null, at: now.getTime() };
    if (changed) this.realtime.notifyAll("backups");
    return state;
  }

  /** Said once, not every minute. */
  private diskWarning = "";

  /** USB keys and external disks plugged into the server. Tests use a folder. */
  async drives(): Promise<UsbStateDto["drives"]> {
    const testDir = this.backups.config?.usbTestDir;
    if (testDir) {
      if (!existsSync(testDir)) return [];
      return [{ drive: "test", label: "TEST", freeBytes: Number(statfsSync(testDir).bavail) * Number(statfsSync(testDir).bsize) }];
    }
    if (process.platform !== "win32") return [];
    try {
      const { stdout } = await exec(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", DISKS_SCRIPT],
        { timeout: 20_000, windowsHide: true },
      );
      const found = JSON.parse(stdout) as FoundDisks;
      const warning = found.way ? "" : found.problem;
      if (warning && warning !== this.diskWarning) this.logger.warn(`USB drives: external disks cannot be recognised: ${warning}`);
      this.diskWarning = warning;
      return usbDrives(found);
    } catch (error) {
      this.logger.warn(`USB drives: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  private root(drive: string): string {
    const testDir = this.backups.config?.usbTestDir;
    if (drive === "test" && testDir) return testDir;
    return `${drive}\\`;
  }

  canSkip(user: AuthUser): boolean {
    return user.role === "manager" || (user.isSupervisor && this.access.has(user, "sup.skip_usb_backup"));
  }

  async state(user: AuthUser, ip: string | null): Promise<UsbStateDto> {
    const state = await this.refresh();
    const gate = this.cached.gate;
    const atServer = isServerAddress(ip);
    const [watch] = await this.database.db.select().from(schema.backupWatch).where(eq(schema.backupWatch.id, 1));
    const [copied] = watch?.usbKeyId
      ? await this.database.db
          .select({ at: schema.backupRuns.finishedAt })
          .from(schema.backupRuns)
          .where(and(eq(schema.backupRuns.kind, "usb"), eq(schema.backupRuns.status, "ok")))
          .orderBy(desc(schema.backupRuns.finishedAt))
          .limit(1)
      : [];
    const [last] = await this.database.db
      .select({ at: schema.usbBackupGates.doneAt, by: schema.users.displayName })
      .from(schema.usbBackupGates)
      .leftJoin(schema.users, eq(schema.users.id, schema.usbBackupGates.doneBy))
      .where(eq(schema.usbBackupGates.month, gate?.month ?? localClock(new Date()).day.slice(0, 7)));
    return {
      state,
      month: gate?.month ?? null,
      dueOn: gate?.dueOn ?? null,
      blockFrom: gate ? gate.blockFrom.toISOString() : null,
      atServer,
      drives: atServer && this.backups.enabled ? await this.drives() : [],
      canSkip: this.canSkip(user),
      lastDone: last?.at ? { at: last.at.toISOString(), by: last.by ?? null } : null,
      auto: watch?.usbKeyId ? { label: watch.usbKeyLabel ?? "", lastAt: copied?.at?.toISOString() ?? null } : null,
      canChoose: user.role === "manager",
    };
  }

  /** Takes a fresh backup and copies it to the key, reads it back to check it, removes the old copies there. */
  private async copyTo(drive: string, slot: string, requestedBy: string | null, now: Date): Promise<TakenBackup | null> {
    const cfg = this.backups.config;
    if (!cfg) throw new ApiException("BACKUPS_UNAVAILABLE");
    const taken = await this.backups.take("usb", slot, requestedBy, now, join(cfg.internalDir, "usb-temp"));
    if (!taken) return null;
    const folder = join(this.root(drive), "Alyassir");
    let target = "";
    try {
      mkdirSync(folder, { recursive: true });
      target = join(folder, taken.name);
      // A slow key: the server goes on answering the other computers meanwhile.
      await copyFile(taken.path, target);
      if ((await sha256File(target)) !== taken.sha256) throw new Error("the copy on the key does not match");
      writeFingerprint(target, taken.sha256);
    } catch (error) {
      if (target) rmSync(target, { force: true });
      // The backup itself was good, but it is not on the key: this copy may be tried again.
      const message = `USB: ${errorText(error)}`;
      await this.database.db.update(schema.backupRuns).set({ status: "failed", error: message.slice(0, 2000), finishedAt: new Date() }).where(eq(schema.backupRuns.id, taken.runId));
      this.logger.error(`USB copy failed: ${errorText(error)}`);
      throw new ApiException("USB_DRIVE_MISSING", { message });
    } finally {
      rmSync(taken.path, { force: true });
      rmSync(`${taken.path}.sha256`, { force: true });
    }
    for (const old of usbCopiesToRemove(readdirSync(folder).filter((n) => /^alyassir-usb-.*\.dump(\.enc)?$/.test(n)))) {
      rmSync(join(folder, old), { force: true });
      rmSync(join(folder, `${old}.sha256`), { force: true });
    }
    return taken;
  }

  /** The copy counts for its month, even when made early (before the reminder). `by`: null for the server itself. */
  private async monthDone(tx: Tx, now: Date, by: string | null, file: string): Promise<string> {
    const month = localClock(now).day.slice(0, 7);
    const wh = await this.backups.workHours();
    const times = usbGateTimes(month, wh, wh.usbTime, now);
    await tx
      .insert(schema.usbBackupGates)
      .values({ month, dueOn: times.dueOn, remindFrom: times.remindFrom, blockFrom: times.blockFrom })
      .onConflictDoNothing();
    await tx.update(schema.usbBackupGates).set({ doneAt: now, doneBy: by, doneFile: file }).where(eq(schema.usbBackupGates.month, month));
    return month;
  }

  /** The copy asked by a person at the server computer. */
  async copy(ctx: RequestContext, user: AuthUser, drive: string, ip: string | null): Promise<UsbStateDto> {
    if (!this.backups.config) throw new ApiException("BACKUPS_UNAVAILABLE");
    if (!isServerAddress(ip)) throw new ApiException("USB_NOT_AT_SERVER");
    if (!(await this.drives()).some((d) => d.drive === drive)) throw new ApiException("USB_DRIVE_MISSING");
    const now = new Date();
    const taken = await this.copyTo(drive, now.toISOString(), user.id, now);
    if (!taken) throw new ApiException("BACKUP_BUSY");
    await this.database.db.transaction(async (tx) => {
      const month = await this.monthDone(tx, now, user.id, taken.name);
      await this.audit.record(tx, ctx, { action: "backup.usb", entityType: "backup", entityId: taken.name, after: { file: taken.name, sha256: taken.sha256, month } });
    });
    await this.refresh();
    this.realtime.notifyAll("backups");
    return this.state(user, ip);
  }

  /** The manager chooses the key that stays plugged into the server (owner decision 29/12/2026). */
  async chooseKey(ctx: RequestContext, user: AuthUser, drive: string, ip: string | null): Promise<UsbStateDto> {
    if (!this.backups.config) throw new ApiException("BACKUPS_UNAVAILABLE");
    if (!isServerAddress(ip)) throw new ApiException("USB_NOT_AT_SERVER");
    const key = (await this.drives()).find((d) => d.drive === drive);
    if (!key) throw new ApiException("USB_DRIVE_MISSING");
    const id = this.keyId(drive) ?? randomUUID();
    try {
      mkdirSync(join(this.root(drive), "Alyassir"), { recursive: true });
      writeFileSync(join(this.root(drive), "Alyassir", KEY_FILE), JSON.stringify({ id }));
    } catch (error) {
      this.logger.error(`USB key: ${errorText(error)}`);
      throw new ApiException("USB_DRIVE_MISSING");
    }
    const label = `${key.drive} ${key.label}`.trim();
    await this.database.db.transaction(async (tx) => {
      await tx.update(schema.backupWatch).set({ usbKeyId: id, usbKeyLabel: label, usbAlertDay: null }).where(eq(schema.backupWatch.id, 1));
      await this.audit.record(tx, ctx, { action: "backup.usb_key", entityType: "backup", entityId: "usb", after: { key: label } });
    });
    this.realtime.notifyAll("backups");
    return this.state(user, ip);
  }

  /** Back to the monthly copy by hand. */
  async forgetKey(ctx: RequestContext, user: AuthUser, ip: string | null): Promise<UsbStateDto> {
    await this.database.db.transaction(async (tx) => {
      const [w] = await tx.select().from(schema.backupWatch).where(eq(schema.backupWatch.id, 1));
      await tx.update(schema.backupWatch).set({ usbKeyId: null, usbKeyLabel: null, usbAlertDay: null }).where(eq(schema.backupWatch.id, 1));
      await this.audit.record(tx, ctx, { action: "backup.usb_key", entityType: "backup", entityId: "usb", before: { key: w?.usbKeyLabel ?? null }, after: { key: null } });
    });
    this.realtime.notifyAll("backups");
    return this.state(user, ip);
  }

  private keyId(drive: string): string | null {
    try {
      const id = (JSON.parse(readFileSync(join(this.root(drive), "Alyassir", KEY_FILE), "utf8")) as { id?: unknown }).id;
      return typeof id === "string" && /^[0-9a-f-]{36}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  /**
   * Called by the backup schedule: today's copy on the key that stays plugged in, at the time of the
   * daily backup (after the working hours, or at the first start after them). "missing": the key is not
   * there; no message for that, the monthly reminder is still in place.
   */
  async autoCopy(now: Date): Promise<"nothing" | "missing" | "done"> {
    if (!this.backups.enabled) return "nothing";
    const db = this.database.db;
    const [w] = await db.select().from(schema.backupWatch).where(eq(schema.backupWatch.id, 1));
    if (!w?.usbKeyId) return "nothing";
    const slot = `auto:${dailySlot(now, await this.backups.workHours())}`;
    const [copied] = await db
      .select({ id: schema.backupRuns.id })
      .from(schema.backupRuns)
      .where(and(eq(schema.backupRuns.kind, "usb"), eq(schema.backupRuns.slot, slot), eq(schema.backupRuns.status, "ok")));
    if (copied) return "nothing";
    const drive = (await this.drives()).find((d) => this.keyId(d.drive) === w.usbKeyId)?.drive;
    if (!drive) return "missing";
    try {
      const taken = await this.copyTo(drive, slot, null, now);
      if (!taken) return "nothing";
      await db.transaction((tx) => this.monthDone(tx, now, null, taken.name));
    } catch (error) {
      // A real problem with a key that is there: one message a day (a failed backup has its own message).
      const today = businessDay(now);
      if (error instanceof ApiException && error.code === "USB_DRIVE_MISSING" && w.usbAlertDay !== today) {
        const text = String((error.getResponse() as { message?: string }).message ?? error.code);
        await db.transaction(async (tx) => {
          await tx.update(schema.backupWatch).set({ usbAlertDay: today }).where(eq(schema.backupWatch.id, 1));
          await messageManager(this.messages, tx, "backup_failed", { kind: "usb", error: text.slice(0, 500) });
        });
      }
      throw error;
    }
    await this.refresh(now);
    this.realtime.notifyAll("backups");
    return "done";
  }

  /** Manager, or a supervisor with "skip the USB copy": with a reason, written in the audit log; the manager is told. */
  async skip(ctx: RequestContext, user: AuthUser, reason: string, ip: string | null): Promise<UsbStateDto> {
    if (!this.canSkip(user)) throw new ApiException("FORBIDDEN");
    const state = await this.refresh();
    const gate = this.cached.gate;
    if (state === "none" || !gate) throw new ApiException("CONFLICT");
    await this.database.db.transaction(async (tx) => {
      await tx.update(schema.usbBackupGates).set({ skippedAt: new Date(), skippedBy: user.id, skipReason: reason }).where(eq(schema.usbBackupGates.month, gate.month));
      await this.audit.record(tx, ctx, { action: "backup.usb_skip", entityType: "backup", entityId: gate.month, reason, after: { month: gate.month } });
      await messageManager(this.messages, tx, "usb_skipped", { employee: user.displayName, month: gate.month, reason });
    });
    await this.refresh();
    this.realtime.notifyAll("backups");
    return this.state(user, ip);
  }
}
