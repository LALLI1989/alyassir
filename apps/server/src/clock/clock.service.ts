import { uptime } from "node:os";
import { performance } from "node:perf_hooks";
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { schema } from "@alyassir/db";
import { judgeClock, trustedAtStart, trustedLater, type ClockState, type TrustedTime } from "@alyassir/domain";
import type { ClockDto } from "@alyassir/shared";
import { AuditService } from "../audit/audit.service";
import { verifyPassword } from "../auth/passwords";
import type { AuthUser, RequestContext } from "../common/context";
import { ApiException } from "../common/errors";
import { DatabaseService } from "../database.service";
import { RealtimeService } from "../realtime/realtime.service";

const perf0 = performance.now();
const uptime0 = uptime();

/**
 * Notices a wrong clock on the server computer (owner decision 28/12/2026; rules in
 * packages/domain/src/clock.ts). While the clock is doubtful, nothing new is recorded (ClockGuard)
 * and nothing runs by itself: late instalments, automatic SMS, backups by the hour, removal of old
 * backups. It ends by itself when the clock is right again, or when the manager confirms it.
 */
@Injectable()
export class ClockService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("Clock");
  private timer: NodeJS.Timeout | null = null;
  /** Where the real time was at `anchor` (on the counter below); null until read from the database. */
  private trusted: TrustedTime | null = null;
  private anchor = 0;
  private state: ClockState = "new";
  private doubtSince: Date | null = null;
  private writing: Promise<void> = Promise.resolve();

  /**
   * The clock of the computer. On Windows Node.js follows a change backwards at once, but goes on with
   * the right time for up to a minute after a jump ahead: the jump is noticed when dates would become
   * wrong, not before. Tests replace it.
   */
  now: () => number = () => Date.now();
  /**
   * Milliseconds that really passed, whatever happens to the clock: two counters of the computer,
   * the larger one, so the time spent asleep counts even if one of them stops. Tests replace it.
   */
  elapsed: () => number = () => Math.max(performance.now(), perf0 + (uptime() - uptime0) * 1000);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const warn = (e: unknown) => this.logger.warn(e instanceof Error ? e.message : String(e));
    await this.doubtful().catch(warn);
    if (process.env.ALYASSIR_DISABLE_JOBS === "1") return;
    this.timer = setInterval(() => {
      this.doubtful()
        .then(() => this.save())
        .catch(warn);
    }, 60_000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Reads what the server knew when it stopped. */
  async load(): Promise<void> {
    const [row] = await this.database.db.select().from(schema.clockWatch).where(eq(schema.clockWatch.id, 1));
    if (!row) throw new Error("clock_watch is empty");
    this.trusted = trustedAtStart(row.lastSeenAt?.getTime() ?? null, row.state, this.now());
    this.anchor = this.elapsed();
    this.state = row.state;
    this.doubtSince = row.doubtSince;
  }

  /** Is the clock doubtful right now? Looked at again at every call: a change is seen at once. */
  async doubtful(): Promise<boolean> {
    if (!this.trusted) await this.load();
    return this.check();
  }

  private range(): TrustedTime {
    const trusted = this.trusted ?? { from: this.now(), to: this.now() };
    return trustedLater(trusted, this.elapsed() - this.anchor);
  }

  private check(): boolean {
    const now = this.now();
    const range = this.range();
    const verdict = judgeClock(now, range);
    const before = this.state;
    if (verdict === "ok") this.trust(now);
    else this.state = verdict;
    if (verdict !== before) {
      const wasDoubtful = before !== "ok" && before !== "new";
      if (verdict !== "ok" && !wasDoubtful) {
        this.doubtSince = new Date(now);
        this.logger.warn(`The clock is doubtful (${verdict}): it shows ${new Date(now).toISOString()}, expected about ${new Date(range.from).toISOString()}`);
        this.note("system.clock_doubt", { state: verdict, clock: new Date(now).toISOString(), expected: new Date(range.from).toISOString() });
      }
      if (verdict === "ok" && wasDoubtful) {
        this.logger.log("The clock is right again");
        this.note("system.clock_ok", { clock: new Date(now).toISOString() });
      }
      void this.save().catch(() => undefined);
      this.realtime.notifyAll("clock");
    }
    return verdict !== "ok";
  }

  private trust(now: number): void {
    this.trusted = { from: now, to: now };
    this.anchor = this.elapsed();
    this.state = "ok";
    this.doubtSince = null;
  }

  /** One write at a time, in order. */
  private write(fn: () => Promise<unknown>): Promise<void> {
    const next = this.writing.catch(() => undefined).then(async () => void (await fn()));
    this.writing = next;
    // Whoever waits for it sees the error; nobody waiting must not stop the server.
    next.catch(() => undefined);
    return next;
  }

  private note(action: string, after: Record<string, unknown>): void {
    this.write(() => this.database.db.insert(schema.auditLog).values({ userId: null, action, entityType: "system", entityId: "clock", after, device: "server" })).catch((e: unknown) =>
      this.logger.warn(e instanceof Error ? e.message : String(e)),
    );
  }

  /** Writes the last time known for sure (every minute, at each change, and after a restore). */
  save(): Promise<void> {
    return this.write(async () => {
      if (!this.trusted) return;
      await this.database.db
        .update(schema.clockWatch)
        .set({ lastSeenAt: new Date(this.range().from), state: this.state, doubtSince: this.doubtSince })
        .where(eq(schema.clockWatch.id, 1));
    });
  }

  async view(): Promise<ClockDto> {
    const doubtful = await this.doubtful();
    return {
      doubtful,
      reason: this.state === "back" || this.state === "jump" || this.state === "off" ? this.state : null,
      serverTime: new Date(this.now()).toISOString(),
      since: doubtful && this.doubtSince ? this.doubtSince.toISOString() : null,
    };
  }

  /** The manager says the clock of the server is right (his password, written in the audit log). */
  async confirm(ctx: RequestContext, user: AuthUser, password: string): Promise<ClockDto> {
    if (user.role !== "manager") throw new ApiException("FORBIDDEN");
    const [me] = await this.database.db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, user.id));
    if (!me || !(await verifyPassword(me.hash, password))) throw new ApiException("WRONG_PASSWORD");
    if (!(await this.doubtful())) return this.view();
    const now = new Date(this.now());
    const before = { state: this.state, expected: new Date(this.range().from).toISOString() };
    await this.database.db.transaction(async (tx) => {
      await tx.update(schema.clockWatch).set({ lastSeenAt: now, state: "ok", doubtSince: null, confirmedBy: user.id, confirmedAt: now }).where(eq(schema.clockWatch.id, 1));
      await this.audit.record(tx, ctx, { action: "system.clock_confirm", entityType: "system", entityId: "clock", before, after: { clock: now.toISOString() } });
    });
    this.trust(now.getTime());
    this.realtime.notifyAll("clock");
    return this.view();
  }
}
