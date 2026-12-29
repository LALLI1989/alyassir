/**
 * Backups that look after themselves (owner decision 29/12/2026): the server checks its own work and the
 * manager looks once a week. Every minute of the backup schedule:
 * - space: the Google space and the server's disk, a message before they are full (once a week while it lasts);
 * - test: once a week the newest backup is really restored in a separate database; a message if it fails;
 * - report: one message on the first working day of the week. On an ordinary day the manager gets nothing.
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { schema } from "@alyassir/db";
import { addDays, businessDay, driveCheckDue, hourlySlot, restoreTestDue, weekMonday, type WorkHours } from "@alyassir/domain";
import { DatabaseService } from "../database.service";
import { MessagesService } from "../messages/messages.service";
import { messageManager } from "../money/payments.service";
import { RealtimeService } from "../realtime/realtime.service";
import { BackupCodeService } from "./code.service";
import { BackupsService, errorText } from "./backups.service";

type Watch = typeof schema.backupWatch.$inferSelect;

@Injectable()
export class WatchService {
  private readonly logger = new Logger("BackupWatch");
  private lastSlot: string | null = null;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(BackupCodeService) private readonly code: BackupCodeService,
    @Inject(MessagesService) private readonly messages: MessagesService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  /** One pass, after the backups of the schedule. One check that fails does not stop the others. */
  async run(now: Date): Promise<void> {
    const wh = await this.backups.workHours();
    for (const [name, check] of [
      ["space", () => this.space(now, wh)],
      ["test restore", () => this.test(now, wh)],
      ["report", () => this.report(now, wh)],
    ] as const) {
      await check().catch((e: unknown) => this.logger.warn(`${name}: ${errorText(e)}`));
    }
  }

  private async watch(): Promise<Watch> {
    const [w] = await this.database.db.select().from(schema.backupWatch).where(eq(schema.backupWatch.id, 1));
    if (!w) throw new Error("backup_watch is empty");
    return w;
  }

  /** Remembers `change` and tells the manager, both or neither. */
  private async tell(change: Partial<Watch>, event: string, params: Record<string, unknown>): Promise<void> {
    const managerId = await this.database.db.transaction(async (tx) => {
      await tx.update(schema.backupWatch).set(change).where(eq(schema.backupWatch.id, 1));
      return messageManager(this.messages, tx, event, params);
    });
    if (managerId) this.messages.notify([managerId]);
    this.realtime.notifyAll("backups");
  }

  private async space(now: Date, wh: WorkHours): Promise<void> {
    const slot = hourlySlot(now, wh);
    if (!slot || slot === this.lastSlot) return;
    this.lastSlot = slot;
    const s = await this.backups.space();
    const low = s.driveLow || s.diskLow;
    const { spaceAlertDay } = await this.watch();
    const today = businessDay(now);
    if (!low) {
      if (spaceAlertDay) await this.database.db.update(schema.backupWatch).set({ spaceAlertDay: null }).where(eq(schema.backupWatch.id, 1));
      return;
    }
    if (spaceAlertDay && spaceAlertDay > addDays(today, -7)) return;
    await this.tell({ spaceAlertDay: today }, "backup_space", { ...s });
  }

  private async test(now: Date, wh: WorkHours): Promise<void> {
    const w = await this.watch();
    if (!restoreTestDue(now, wh, w.restoreOkWeek, w.restoreAt ? businessDay(w.restoreAt) : null)) return;
    // It needs room for a second database; the manager already knows that the disk is nearly full.
    if ((await this.backups.space()).diskLow) return;
    const done = await this.backups.testRestore();
    if (!done) return;
    const result = { restoreAt: now, restoreOk: done.error === null, restoreFile: done.file, restoreError: done.error?.slice(0, 1000) ?? null };
    if (done.error === null) {
      this.logger.log(`Test restore of ${done.file}: good`);
      await this.database.db
        .update(schema.backupWatch)
        .set({ ...result, restoreOkWeek: weekMonday(businessDay(now)) })
        .where(eq(schema.backupWatch.id, 1));
      this.realtime.notifyAll("backups");
    } else {
      this.logger.error(`Test restore of ${done.file} failed: ${done.error}`);
      await this.tell(result, "restore_test_failed", { file: done.file, error: done.error.slice(0, 500) });
    }
  }

  private async report(now: Date, wh: WorkHours): Promise<void> {
    // When somebody is there to read it.
    if (!hourlySlot(now, wh)) return;
    const today = businessDay(now);
    const w = await this.watch();
    if (!driveCheckDue(today, wh.days, w.reportWeek)) return;
    const db = this.database.db;
    const runs = schema.backupRuns;
    const [taken] = await db
      .select({ n: sql<number>`count(*)::int`, last: sql<Date | string | null>`max(${runs.finishedAt})` })
      .from(runs)
      .where(and(eq(runs.status, "ok"), inArray(runs.kind, ["hourly", "daily", "manual"]), gte(runs.finishedAt, new Date(now.getTime() - 7 * 86_400_000))));
    const [usb] = await db.select({ at: runs.finishedAt }).from(runs).where(and(eq(runs.status, "ok"), eq(runs.kind, "usb"))).orderBy(desc(runs.finishedAt)).limit(1);
    const space = await this.backups.space();
    await this.tell({ reportWeek: weekMonday(today) }, "backup_report", {
      count: taken?.n ?? 0,
      lastAt: taken?.last ? new Date(taken.last).toISOString() : null,
      testAt: w.restoreAt?.toISOString() ?? null,
      testOk: w.restoreOk,
      usbAt: usb?.at?.toISOString() ?? null,
      locked: (await this.code.state()).state === "active",
      ...space,
    });
  }
}
