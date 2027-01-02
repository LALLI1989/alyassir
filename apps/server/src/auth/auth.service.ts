import { Inject, Injectable } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { schema } from "@alyassir/db";
import { afterFailedLogin, canSeeSafeAndBank, effectivePermissions, isIdleExpired, isLocked } from "@alyassir/domain";
import {
  ACCESS_TOKEN_MINUTES,
  type LoginInput,
  type LoginResponse,
  type MeDto,
  type RefreshResponse,
} from "@alyassir/shared";
import { AuditService } from "../audit/audit.service";
import type { AuthUser, RequestContext } from "../common/context";
import { ApiException } from "../common/errors";
import { DatabaseService, type DbOrTx } from "../database.service";
import { RealtimeService } from "../realtime/realtime.service";
import { SettingsService } from "../settings/settings.service";
import { SERVER_VERSION } from "../version";
import { burnTime, hashPassword, newRefreshToken, sha256, verifyPassword } from "./passwords";

/** Technical upper bound of a session; inactivity normally ends it much earlier. */
const SESSION_MAX_DAYS = 7;
/** Activity is written at most this often, to keep requests cheap. */
const ACTIVITY_WRITE_MS = 30_000;
/** Why a session ended when the same account signed in on another computer (owner decision 05/12/2026). */
export const SIGNED_IN_ELSEWHERE = "signed_in_elsewhere";

/** The code a computer gets for a session that was ended: its own message for a sign-in elsewhere. */
function endedCode(reason: string | null | undefined): "SIGNED_IN_ELSEWHERE" | "UNAUTHENTICATED" {
  return reason === SIGNED_IN_ELSEWHERE ? "SIGNED_IN_ELSEWHERE" : "UNAUTHENTICATED";
}

interface TokenPayload {
  sub: string;
  sid: string;
}

type UserRow = typeof schema.users.$inferSelect;

@Injectable()
export class AuthService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(JwtService) private readonly jwt: JwtService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  async grantedCodes(db: DbOrTx, userId: string): Promise<string[]> {
    const rows = await db
      .select({ code: schema.userPermissions.code })
      .from(schema.userPermissions)
      .where(eq(schema.userPermissions.userId, userId));
    return rows.map((r) => r.code);
  }

  async me(db: DbOrTx, user: UserRow): Promise<MeDto> {
    const subject = { role: user.role, isSupervisor: user.isSupervisor, granted: await this.grantedCodes(db, user.id) };
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      isSupervisor: user.isSupervisor,
      language: user.language,
      permissions: effectivePermissions(subject),
      canSeeSafeAndBank: canSeeSafeAndBank(subject),
    };
  }

  private accessToken(userId: string, sessionId: string): string {
    return this.jwt.sign({ sub: userId, sid: sessionId } satisfies TokenPayload, {
      expiresIn: ACCESS_TOKEN_MINUTES * 60,
    });
  }

  async login(ctx: RequestContext, input: LoginInput): Promise<LoginResponse> {
    const u = schema.users;
    const now = new Date();
    // Outcome is decided inside the transaction; failures are committed (counters, audit) then thrown.
    const outcome = await this.database.db.transaction(async (tx) => {
      const [user] = await tx
        .select()
        .from(u)
        .where(sql`lower(${u.username}) = lower(${input.username})`)
        .for("update");
      if (!user) {
        await burnTime(input.password);
        await this.audit.record(tx, ctx, { action: "auth.login_failed", after: { username: input.username } }, null);
        return { error: "INVALID_CREDENTIALS" as const };
      }
      // Counted for this account on this computer only (owner decision 01/01/2027): somebody who mistypes
      // elsewhere never locks the account here. The address of the connection, not the name the computer says.
      const l = schema.loginLocks;
      const ip = ctx.ip ?? "unknown";
      const [lock] = await tx.select().from(l).where(and(eq(l.userId, user.id), eq(l.ip, ip)));
      const counters = { failedAttempts: lock?.failedAttempts ?? 0, lockedUntil: lock?.lockedUntil ?? null };
      if (isLocked(counters, now)) return { error: "ACCOUNT_LOCKED" as const, lockedUntil: counters.lockedUntil };
      if (!(await verifyPassword(user.passwordHash, input.password))) {
        const next = { ...afterFailedLogin(counters, now), device: ctx.device, updatedAt: now };
        await tx.insert(l).values({ userId: user.id, ip, ...next }).onConflictDoUpdate({ target: [l.userId, l.ip], set: next });
        await this.audit.record(tx, ctx, { action: "auth.login_failed", entityType: "user", entityId: user.id }, user.id);
        if (next.lockedUntil) {
          await this.audit.record(tx, ctx, { action: "auth.locked", entityType: "user", entityId: user.id, after: { lockedUntil: next.lockedUntil } }, user.id);
          return { error: "ACCOUNT_LOCKED" as const, lockedUntil: next.lockedUntil };
        }
        return { error: "INVALID_CREDENTIALS" as const };
      }
      if (!user.isActive) return { error: "ACCOUNT_DISABLED" as const };

      if (lock) await tx.update(l).set({ failedAttempts: 0, lockedUntil: null, updatedAt: now }).where(and(eq(l.userId, user.id), eq(l.ip, ip)));
      const refresh = newRefreshToken();
      const [session] = await tx
        .insert(schema.sessions)
        .values({
          userId: user.id,
          refreshTokenHash: refresh.hash,
          device: ctx.device,
          ip: ctx.ip,
          expiresAt: new Date(now.getTime() + SESSION_MAX_DAYS * 86_400_000),
        })
        .returning({ id: schema.sessions.id });
      if (!session) throw new ApiException("INTERNAL");
      // One account, one computer (owner decision 05/12/2026), the manager's too: every other open
      // session of this account ends now. That computer learns it at once (its live link is cut).
      const ended = await tx
        .update(schema.sessions)
        .set({ revokedAt: now, revokedReason: SIGNED_IN_ELSEWHERE })
        .where(and(eq(schema.sessions.userId, user.id), ne(schema.sessions.id, session.id), isNull(schema.sessions.revokedAt)))
        .returning({ id: schema.sessions.id, device: schema.sessions.device });
      await this.audit.record(
        tx,
        ctx,
        { action: "auth.login", entityType: "session", entityId: session.id, after: { device: ctx.device, endedSessions: ended.map((s) => s.device) } },
        user.id,
      );
      return { user, sessionId: session.id, refreshToken: refresh.token, me: await this.me(tx, user), ended: ended.map((s) => s.id) };
    });

    if (outcome.error) {
      const extra = outcome.error === "ACCOUNT_LOCKED" && outcome.lockedUntil ? { lockedUntil: outcome.lockedUntil.toISOString() } : {};
      throw new ApiException(outcome.error, extra);
    }
    if (outcome.ended.length) this.realtime.disconnectSessions(outcome.ended);
    return {
      accessToken: this.accessToken(outcome.user.id, outcome.sessionId),
      refreshToken: outcome.refreshToken,
      accessTokenExpiresIn: ACCESS_TOKEN_MINUTES * 60,
      serverVersion: SERVER_VERSION,
      me: outcome.me,
    };
  }

  /** New token pair. The old refresh token stops working (rotation). */
  async refresh(refreshToken: string): Promise<RefreshResponse> {
    const s = schema.sessions;
    const idle = await this.settings.idleTimeoutMinutes();
    const now = new Date();
    const result = await this.database.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ session: s, user: schema.users })
        .from(s)
        .innerJoin(schema.users, eq(schema.users.id, s.userId))
        .where(eq(s.refreshTokenHash, sha256(refreshToken)))
        .for("update", { of: s });
      if (!row || row.session.revokedAt) return { error: endedCode(row?.session.revokedReason) };
      if (!row.user.isActive) return { error: "ACCOUNT_DISABLED" as const };
      if (row.session.expiresAt < now || isIdleExpired(row.session.lastActivityAt, idle, now)) {
        await tx.update(s).set({ revokedAt: now, revokedReason: "idle" }).where(eq(s.id, row.session.id));
        return { error: "SESSION_EXPIRED" as const };
      }
      const next = newRefreshToken();
      await tx.update(s).set({ refreshTokenHash: next.hash }).where(eq(s.id, row.session.id));
      return { userId: row.user.id, sessionId: row.session.id, refreshToken: next.token };
    });
    if (result.error) throw new ApiException(result.error);
    return {
      accessToken: this.accessToken(result.userId, result.sessionId),
      refreshToken: result.refreshToken,
      accessTokenExpiresIn: ACCESS_TOKEN_MINUTES * 60,
    };
  }

  async logout(ctx: RequestContext, user: AuthUser): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      await tx
        .update(schema.sessions)
        .set({ revokedAt: new Date(), revokedReason: "logout" })
        .where(and(eq(schema.sessions.id, user.sessionId), isNull(schema.sessions.revokedAt)));
      await this.audit.record(tx, ctx, { action: "auth.logout", entityType: "session", entityId: user.sessionId });
    });
  }

  /**
   * Checks an access token and its session on every request, so that a disabled user or a
   * permission change takes effect at once. `userActive` marks real user activity (not
   * background refreshes), which is what keeps a session alive.
   */
  async authenticate(token: string, userActive: boolean): Promise<AuthUser> {
    let payload: TokenPayload;
    try {
      payload = await this.jwt.verifyAsync<TokenPayload>(token);
    } catch {
      throw new ApiException("UNAUTHENTICATED");
    }
    const s = schema.sessions;
    const db = this.database.db;
    const [row] = await db
      .select({ session: s, user: schema.users })
      .from(s)
      .innerJoin(schema.users, eq(schema.users.id, s.userId))
      .where(and(eq(s.id, payload.sid), eq(s.userId, payload.sub)));
    if (!row || row.session.revokedAt) throw new ApiException(endedCode(row?.session.revokedReason));
    if (!row.user.isActive) throw new ApiException("ACCOUNT_DISABLED");
    const now = new Date();
    const idle = await this.settings.idleTimeoutMinutes();
    if (row.session.expiresAt < now || isIdleExpired(row.session.lastActivityAt, idle, now)) {
      await db.update(s).set({ revokedAt: now, revokedReason: "idle" }).where(eq(s.id, row.session.id));
      throw new ApiException("SESSION_EXPIRED");
    }
    if (userActive && now.getTime() - row.session.lastActivityAt.getTime() > ACTIVITY_WRITE_MS) {
      await db.update(s).set({ lastActivityAt: now }).where(eq(s.id, row.session.id));
    }
    const me = await this.me(db, row.user);
    return {
      id: me.id,
      username: me.username,
      displayName: me.displayName,
      role: me.role,
      isSupervisor: me.isSupervisor,
      permissions: me.permissions,
      sessionId: row.session.id,
    };
  }

  async changePassword(ctx: RequestContext, user: AuthUser, current: string, next: string): Promise<void> {
    const u = schema.users;
    await this.database.db.transaction(async (tx) => {
      const [row] = await tx.select().from(u).where(eq(u.id, user.id)).for("update");
      if (!row || !(await verifyPassword(row.passwordHash, current))) throw new ApiException("WRONG_PASSWORD");
      await tx
        .update(u)
        .set({ passwordHash: await hashPassword(next), passwordChangedAt: new Date(), updatedAt: new Date(), version: row.version + 1 })
        .where(eq(u.id, user.id));
      // Other devices must sign in again with the new password.
      await tx
        .update(schema.sessions)
        .set({ revokedAt: new Date(), revokedReason: "password_changed" })
        .where(and(eq(schema.sessions.userId, user.id), ne(schema.sessions.id, user.sessionId), isNull(schema.sessions.revokedAt)));
      await this.audit.record(tx, ctx, { action: "user.change_password", entityType: "user", entityId: user.id });
    });
  }

  /** Lets the account sign in again on every computer (a new password, or the manager's "unlock"). */
  async clearLocks(tx: DbOrTx, userId: string): Promise<void> {
    await tx.update(schema.loginLocks).set({ failedAttempts: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(schema.loginLocks.userId, userId));
  }

  async revokeAll(tx: DbOrTx, userId: string, reason: string): Promise<void> {
    await tx
      .update(schema.sessions)
      .set({ revokedAt: new Date(), revokedReason: reason })
      .where(and(eq(schema.sessions.userId, userId), isNull(schema.sessions.revokedAt)));
  }

  /** For realtime connections: same checks, no activity update. */
  async socketSession(token: string): Promise<{ userId: string; sessionId: string } | null> {
    try {
      const user = await this.authenticate(token, false);
      return { userId: user.id, sessionId: user.sessionId };
    } catch {
      return null;
    }
  }
}
