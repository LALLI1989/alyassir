/**
 * One 30-digit code locks every backup (owner decision 29/12/2026, SPEC 30). The manager prints it, types
 * its last 5 digits (proof that he has the page), and from then on every file that leaves the server
 * (Google Drive, USB) is locked. The server uses the code by itself; a person needs it only to bring the
 * data back on another computer. It never changes.
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { schema } from "@alyassir/db";
import { formatBackupCode, normalizeBackupCode } from "@alyassir/domain";
import type { BackupCodeDto, BackupCodeState } from "@alyassir/shared";
import { AuditService } from "../audit/audit.service";
import { verifyPassword } from "../auth/passwords";
import type { AuthUser, RequestContext } from "../common/context";
import { ApiException } from "../common/errors";
import type { BackupConfig } from "../config";
import { DatabaseService } from "../database.service";
import { RealtimeService } from "../realtime/realtime.service";
import { BACKUP_CONFIG } from "./backup-config";
import { newBackupCode, readBackupCode, writeBackupCode, type StoredCode } from "./code-store";
import { opensWith } from "./lock";

@Injectable()
export class BackupCodeService {
  private readonly logger = new Logger("BackupCode");

  constructor(
    @Inject(BACKUP_CONFIG) private readonly config: BackupConfig | null,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  private file(): string {
    if (!this.config) throw new ApiException("BACKUPS_UNAVAILABLE");
    return this.config.keyFile;
  }

  private stored(): StoredCode | null {
    return this.config ? readBackupCode(this.config.keyFile) : null;
  }

  /** The code that locks new backups, or null when they are not locked (yet). */
  active(): string | null {
    const s = this.stored();
    return s?.activeSince ? s.code : null;
  }

  async state(): Promise<{ state: BackupCodeState; since: string | null }> {
    const s = this.stored();
    if (s?.activeSince) return { state: "active", since: s.activeSince };
    const [w] = await this.database.db.select({ since: schema.backupWatch.lockedSince }).from(schema.backupWatch).where(eq(schema.backupWatch.id, 1));
    if (w?.since) return { state: "lost", since: w.since.toISOString() };
    return { state: s ? "pending" : "none", since: null };
  }

  /** After a restore of older data: the database learns again that the backups are locked. */
  async remember(): Promise<void> {
    const s = this.stored();
    if (!s?.activeSince) return;
    const w = schema.backupWatch;
    await this.database.db.update(w).set({ lockedSince: new Date(s.activeSince) }).where(and(eq(w.id, 1), isNull(w.lockedSince)));
  }

  private async checkPassword(user: AuthUser, password: string): Promise<void> {
    const [me] = await this.database.db.select({ hash: schema.users.passwordHash }).from(schema.users).where(eq(schema.users.id, user.id));
    if (!me || !(await verifyPassword(me.hash, password))) throw new ApiException("WRONG_PASSWORD");
  }

  /** The code for the printed page (made at the first call). Written in the audit log, without the code. */
  async show(ctx: RequestContext, user: AuthUser, password: string): Promise<BackupCodeDto> {
    const file = this.file();
    await this.checkPassword(user, password);
    let s = this.stored();
    const created = !s;
    if (!s) {
      s = { code: newBackupCode(), createdAt: new Date().toISOString(), activeSince: null };
      writeBackupCode(file, s);
    }
    await this.audit.record(this.database.db, ctx, { action: created ? "backup.code_create" : "backup.code_show", entityType: "backup", entityId: "code" });
    this.realtime.notifyAll("backups");
    return { code: formatBackupCode(s.code), active: s.activeSince !== null };
  }

  /** The manager typed the last 5 digits of his page: from now on the backups are locked. */
  async confirm(ctx: RequestContext, last: string): Promise<void> {
    const s = this.stored();
    if (!s) throw new ApiException("BACKUP_CODE_MISSING");
    if (!s.code.endsWith(last)) throw new ApiException("BACKUP_CODE_WRONG");
    if (!s.activeSince) await this.activate(ctx, s.code, s.createdAt, "backup.code_confirm");
  }

  /** The code of an earlier page, on a server that does not have it. `sample`: a locked backup it must open. */
  async use(ctx: RequestContext, user: AuthUser, password: string, typed: string, sample: string | null): Promise<void> {
    this.file();
    await this.checkPassword(user, password);
    if (this.active()) throw new ApiException("CONFLICT");
    const code = normalizeBackupCode(typed);
    if (!code) throw new ApiException("BACKUP_CODE_TYPO");
    if (sample && !(await opensWith(sample, code).catch(() => true))) throw new ApiException("BACKUP_CODE_WRONG");
    await this.activate(ctx, code, new Date().toISOString(), "backup.code_use");
  }

  private async activate(ctx: RequestContext, code: string, createdAt: string, action: string): Promise<void> {
    const now = new Date();
    writeBackupCode(this.file(), { code, createdAt, activeSince: now.toISOString() });
    await this.database.db.transaction(async (tx) => {
      await tx.update(schema.backupWatch).set({ lockedSince: now }).where(eq(schema.backupWatch.id, 1));
      await this.audit.record(tx, ctx, { action, entityType: "backup", entityId: "code" });
    });
    this.logger.log("The backups are locked from now on");
    this.realtime.notifyAll("backups");
  }
}
