import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, desc, eq, sql } from "drizzle-orm";
import { schema, type Db } from "@alyassir/db";
import { addDays, isoWeekday, localClock, normalizeGatewayUrl, toSmsNumber } from "@alyassir/domain";
import { smsParts, type SmsDto, type SmsMode, type SmsResendDto, type SmsSettingsDto, type SmsSettingsInput, type SmsState } from "@alyassir/shared";
import { AuditService } from "../audit/audit.service";
import { ClockService } from "../clock/clock.service";
import type { AuthUser, RequestContext } from "../common/context";
import { ApiException } from "../common/errors";
import { DatabaseService, type DbOrTx } from "../database.service";
import { MessagesService } from "../messages/messages.service";
import { messageManager } from "../money/payments.service";
import { RealtimeService } from "../realtime/realtime.service";
import { ContactsService, type Composed, type ComposeInput } from "./contacts.service";
import { GatewayError, gatewaySend, gatewayStatus, smsCloudUrl, type GatewayConfig } from "./sms-gateway";

export const SMS_AUTO_JOB = "sms_auto";
/** At most this many automatic SMS a day, so the operator does not block the agency's number. */
export const SMS_AUTO_DAILY_LIMIT = 200;
/** The phone is asked about a message for 3 days at most (a "sent" one for 1 day: no report may come). */
const POLL_DAYS = 3;
const POLL_BATCH = 20;
/** Through the cloud, a message the phone has not taken after an hour: the manager is told (once a day). */
const OFFLINE_AFTER_MS = 3_600_000;

/** "Send the failed ones again" (owner decision 01/01/2027): those of the last days, this many at a time. */
const RESEND_DAYS = 7;
const RESEND_MAX = 200;

const RANK: Record<SmsState, number> = { pending: 0, processed: 1, sent: 2, delivered: 3, failed: 3 };

type SettingsRow = typeof schema.smsSettings.$inferSelect;

/** Messages with their client, policy and author, for the API. */
function smsQuery(db: Db) {
  const m = schema.smsMessages;
  return db
    .select({
      m,
      clientName: sql<string | null>`CASE WHEN ${schema.clients.kind} = 'company' AND ${schema.clients.companyName} IS NOT NULL THEN ${schema.clients.companyName} ELSE ${schema.clients.fullName} END`,
      policyNumber: schema.policies.policyNumber,
      by: schema.users.displayName,
      resent: sql<boolean>`EXISTS (SELECT 1 FROM sms_messages again WHERE again.resend_of = ${m.id})`,
    })
    .from(m)
    .leftJoin(schema.clients, eq(schema.clients.id, m.clientId))
    .leftJoin(schema.policies, eq(schema.policies.id, m.policyId))
    .leftJoin(schema.users, eq(schema.users.id, m.createdBy));
}
type SmsRow = Awaited<ReturnType<typeof smsQuery>>[number];

export interface AutoRun {
  /** Why nothing (more) was sent: off, the server's clock is doubtful, before going live, too early, not a working day, already done today, the phone does not answer. */
  reason: "off" | "clock" | "historical" | "early" | "not_working_day" | "done" | "unreachable" | null;
  sent: number;
  skipped: number;
  failed: number;
}

/** The id the phone keeps for an automatic reminder, or for a failed message sent again: the same key always gives the same id. */
export function autoMessageId(key: string): string {
  const h = createHash("sha256").update(`sms:${key}`).digest("hex");
  const variant = ((parseInt(h.charAt(16), 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * SMS by the agency's Android phone (owner decision 08/12/2026, SPEC 18.4): by hand from the same
 * places as WhatsApp, and once live every working day at the manager's hour for renewals and
 * instalments, each one once. A line is written only once the phone took the message.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger("Sms");

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(ContactsService) private readonly contacts: ContactsService,
    @Inject(MessagesService) private readonly messages: MessagesService,
    @Inject(ClockService) private readonly clock: ClockService,
  ) {}

  private async row(db: DbOrTx = this.database.db): Promise<SettingsRow> {
    const [s] = await db.select().from(schema.smsSettings).where(eq(schema.smsSettings.id, 1));
    if (!s) throw new ApiException("INTERNAL");
    return s;
  }

  /** How to reach the phone the chosen way (or another one, for the messages that went that way). */
  private config(s: Pick<SettingsRow, "mode" | "gatewayUrl" | "username" | "password" | "cloudUsername" | "cloudPassword">, channel: SmsMode = s.mode): GatewayConfig | null {
    if (channel === "cloud") {
      return s.cloudUsername && s.cloudPassword ? { channel, url: smsCloudUrl(), username: s.cloudUsername, password: s.cloudPassword } : null;
    }
    const url = s.gatewayUrl ? normalizeGatewayUrl(s.gatewayUrl) : null;
    return url ? { channel, url, username: s.username, password: s.password } : null;
  }

  private dto(s: SettingsRow): SmsSettingsDto {
    return {
      mode: s.mode,
      gatewayAddress: s.gatewayUrl,
      username: s.username,
      hasPassword: s.password !== "",
      cloudUsername: s.cloudUsername,
      hasCloudPassword: s.cloudPassword !== "",
      autoEnabled: s.autoEnabled,
      autoTime: s.autoTime,
      renewalDays: s.renewalDays,
      instalmentDays: s.instalmentDays,
      language: s.language,
      version: s.version,
    };
  }

  async settings(): Promise<SmsSettingsDto> {
    return this.dto(await this.row());
  }

  /** Whether the SMS buttons are shown: the phone is set up. */
  async ready(): Promise<{ ready: boolean }> {
    return { ready: this.config(await this.row()) !== null };
  }

  async updateSettings(ctx: RequestContext, user: AuthUser, input: SmsSettingsInput): Promise<SmsSettingsDto> {
    const url = input.gatewayAddress ? normalizeGatewayUrl(input.gatewayAddress) : "";
    if (url === null) throw new ApiException("VALIDATION", { fields: { gatewayAddress: "address_format" } });
    await this.database.db.transaction(async (tx) => {
      const [s] = await tx.select().from(schema.smsSettings).where(eq(schema.smsSettings.id, 1)).for("update");
      if (!s) throw new ApiException("INTERNAL");
      if (s.version !== input.version) throw new ApiException("VERSION_CONFLICT");
      const next = {
        gatewayUrl: url,
        username: input.username,
        password: input.password !== "" ? input.password : s.password,
        mode: input.mode,
        cloudUsername: input.cloudUsername,
        cloudPassword: input.cloudPassword !== "" ? input.cloudPassword : s.cloudPassword,
        autoEnabled: input.autoEnabled,
        autoTime: input.autoTime,
        renewalDays: input.renewalDays,
        instalmentDays: input.instalmentDays,
        language: input.language,
      };
      // The daily sending needs the chosen way to be set up.
      if (next.autoEnabled && !this.config(next)) {
        throw new ApiException("VALIDATION", { fields: next.mode === "cloud" ? { cloudPassword: "required" } : { gatewayAddress: "required" } });
      }
      await tx
        .update(schema.smsSettings)
        .set({ ...next, updatedAt: new Date(), updatedBy: user.id, version: s.version + 1 })
        .where(eq(schema.smsSettings.id, 1));
      // The password never goes into the audit log, only whether it changed.
      const shown = (x: typeof next) => ({
        mode: x.mode,
        gatewayUrl: x.gatewayUrl,
        username: x.username,
        cloudUsername: x.cloudUsername,
        autoEnabled: x.autoEnabled,
        autoTime: x.autoTime,
        renewalDays: x.renewalDays,
        instalmentDays: x.instalmentDays,
        language: x.language,
      });
      await this.audit.record(tx, ctx, {
        action: "settings.sms",
        entityType: "settings",
        entityId: "sms",
        before: shown(s),
        after: { ...shown(next), passwordChanged: next.password !== s.password, cloudPasswordChanged: next.cloudPassword !== s.cloudPassword },
      });
    });
    this.realtime.notifyAll("settings");
    return this.settings();
  }

  private number(raw: string): string {
    const n = toSmsNumber(raw);
    if (n === null) throw new ApiException("NO_PHONE");
    if (n === "landline") throw new ApiException("NOT_MOBILE");
    return n;
  }

  /** What the screen says when the phone (or the cloud) does not take a message. */
  private problem(cfg: GatewayConfig, e: GatewayError): ApiException {
    this.logger.warn(`phone (${cfg.channel}): ${e.message}`);
    const code = e.kind === "refused" ? "SMS_PHONE_REFUSED" : cfg.channel === "cloud" ? "SMS_CLOUD_UNREACHABLE" : "SMS_PHONE_UNREACHABLE";
    return new ApiException(code, { detail: e.message });
  }

  private async handOver(cfg: GatewayConfig, message: { id: string; phone: string; text: string }): Promise<{ state: SmsState; error: string | null }> {
    try {
      return await gatewaySend(cfg, message);
    } catch (e) {
      throw e instanceof GatewayError ? this.problem(cfg, e) : e;
    }
  }

  /** One message the phone took (or refused): a line in the client's contact log, and the message itself. */
  private async write(
    m: Composed,
    sms: { id: string; phone: string; channel: SmsMode; origin: "manual" | "auto"; createdBy: string | null; autoKey?: string; resendOf?: string },
    result: { state: SmsState; error: string | null },
  ): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      const [log] = await tx
        .insert(schema.contactLogs)
        .values({ clientId: m.client.id, policyId: m.policyId, kind: "sms", templateCode: m.templateCode, language: m.language, note: m.note, createdBy: sms.createdBy })
        .returning({ id: schema.contactLogs.id });
      await tx.insert(schema.smsMessages).values({
        ...sms,
        clientId: m.client.id,
        policyId: m.policyId,
        contactLogId: log?.id ?? null,
        body: m.text,
        parts: smsParts(m.text),
        templateCode: m.templateCode,
        language: m.language,
        state: result.state,
        error: result.error,
      });
    });
  }

  /** By hand: the message of a template, handed to the phone, then written in the client's contact log. */
  async send(user: AuthUser, input: ComposeInput): Promise<SmsDto> {
    const cfg = this.config(await this.row());
    if (!cfg) throw new ApiException("SMS_NOT_CONFIGURED");
    const db = this.database.db;
    const m = await this.contacts.compose(db, input);
    const phone = this.number(m.phone);
    const id = randomUUID();
    const result = await this.handOver(cfg, { id, phone, text: m.text });
    await this.write(m, { id, phone, channel: cfg.channel, origin: "manual", createdBy: user.id }, result);
    this.realtime.notifyAll("contacts");
    return this.get(id);
  }

  /**
   * The failed messages worth sending again: of the last days, to a client (not a test), to a number that can
   * receive an SMS today, with nothing sent since about the same thing, and still useful (the policy is not
   * renewed, the instalment or the debt is not paid).
   */
  private async failedToResend(now = new Date()) {
    const res = await this.database.db.execute<{ id: string; client_id: string; policy_id: string | null; template: ComposeInput["template"]; language: "ar" | "fr"; auto_key: string | null; phone: string | null }>(sql`
      SELECT m.id, m.client_id, m.policy_id, m.template_code AS template, m.language, m.auto_key,
        CASE WHEN m.template_code = 'responsible' THEN rc.phone ELSE c.phone END AS phone
      FROM sms_messages m JOIN clients c ON c.id = m.client_id
      LEFT JOIN policies p ON p.id = m.policy_id LEFT JOIN clients rc ON rc.id = p.responsible_client_id
      WHERE m.state = 'failed' AND m.origin <> 'test' AND m.created_at > ${new Date(now.getTime() - RESEND_DAYS * 86_400_000)}
        AND NOT EXISTS (SELECT 1 FROM sms_messages again WHERE again.resend_of = m.id)
        AND NOT EXISTS (
          SELECT 1 FROM sms_messages later
          WHERE later.client_id = m.client_id AND later.policy_id IS NOT DISTINCT FROM m.policy_id AND later.template_code = m.template_code
            AND later.created_at > m.created_at AND later.resend_of IS NULL AND (later.auto_key IS NULL OR m.auto_key IS NULL))
        AND CASE m.template_code
          WHEN 'renewal' THEN NOT EXISTS (SELECT 1 FROM policy_periods n WHERE n.policy_id = m.policy_id AND n.created_at > m.created_at)
            AND NOT EXISTS (SELECT 1 FROM policies r WHERE r.replaces_policy_id = m.policy_id)
          WHEN 'instalment' THEN EXISTS (
            SELECT 1 FROM installments i WHERE i.policy_id = m.policy_id AND i.status IN ('pending', 'partial') AND (m.auto_key IS NULL OR m.auto_key = 'instalment:' || i.id))
          ELSE EXISTS (SELECT 1 FROM installments i JOIN policies ip ON ip.id = i.policy_id WHERE ip.client_id = m.client_id AND (m.policy_id IS NULL OR ip.id = m.policy_id) AND i.status IN ('pending', 'partial'))
            OR EXISTS (SELECT 1 FROM debts d WHERE d.client_id = m.client_id AND (m.policy_id IS NULL OR d.policy_id = m.policy_id) AND d.status = 'open')
        END
      ORDER BY m.created_at, m.id LIMIT ${RESEND_MAX}`);
    return res.rows.flatMap((r) => {
      const phone = toSmsNumber(r.phone ?? "");
      return phone === null || phone === "landline" ? [] : [{ ...r, phone }];
    });
  }

  /** How many messages the button would send. */
  async resendable(): Promise<{ count: number }> {
    return { count: (await this.failedToResend()).length };
  }

  /**
   * The manager's button, never by itself (owner decision 01/01/2027): each message is written again with
   * today's amounts and dates, and goes the way chosen today. The id comes from the failed message, so a
   * cut in the middle never sends the same one twice.
   */
  async resendFailed(ctx: RequestContext, user: AuthUser): Promise<SmsResendDto> {
    const cfg = this.config(await this.row());
    if (!cfg) throw new ApiException("SMS_NOT_CONFIGURED");
    const db = this.database.db;
    const failed = await this.failedToResend();
    const result: SmsResendDto = { sent: 0, failed: 0, left: failed.length };
    for (const f of failed) {
      const instalmentId = f.auto_key?.startsWith("instalment:") ? f.auto_key.slice("instalment:".length) : undefined;
      const m = await this.contacts.compose(db, {
        clientId: f.client_id,
        policyId: f.policy_id,
        template: f.template,
        language: f.language,
        toResponsible: f.template === "responsible",
        ...(instalmentId ? { instalmentId } : {}),
      });
      const id = autoMessageId(`resend:${f.id}`);
      let sent: { state: SmsState; error: string | null };
      try {
        sent = await gatewaySend(cfg, { id, phone: f.phone, text: m.text });
      } catch (e) {
        if (!(e instanceof GatewayError)) throw e;
        if (e.blocksAll) {
          const problem = this.problem(cfg, e);
          if (result.sent + result.failed === 0) throw problem;
          break;
        }
        // This message only: its line keeps the reason of this time.
        await db.update(schema.smsMessages).set({ error: e.message.slice(0, 500), updatedAt: new Date() }).where(eq(schema.smsMessages.id, f.id));
        result.failed++;
        result.left--;
        continue;
      }
      await this.write(m, { id, phone: f.phone, channel: cfg.channel, origin: "manual", createdBy: user.id, resendOf: f.id }, sent);
      if (sent.state === "failed") result.failed++;
      else result.sent++;
      result.left--;
    }
    if (failed.length) {
      await this.audit.record(db, ctx, { action: "sms.resend", entityType: "settings", entityId: "sms", after: result });
      this.realtime.notifyAll("contacts");
    }
    return result;
  }

  /** A test message from the settings, to any mobile number: is the phone set up right? */
  async test(user: AuthUser, rawPhone: string): Promise<SmsDto> {
    const s = await this.row();
    const cfg = this.config(s);
    if (!cfg) throw new ApiException("SMS_NOT_CONFIGURED");
    const phone = this.number(rawPhone);
    const [agency] = await this.database.db.select({ ar: schema.agencySettings.nameAr, fr: schema.agencySettings.nameFr }).from(schema.agencySettings).where(eq(schema.agencySettings.id, 1));
    const text = s.language === "fr" ? `Message de test de ${agency?.fr ?? ""} : les SMS fonctionnent.` : `رسالة تجربة من ${agency?.ar ?? ""}: الرسائل القصيرة تعمل.`;
    const id = randomUUID();
    const result = await this.handOver(cfg, { id, phone, text });
    await this.database.db.insert(schema.smsMessages).values({
      id,
      phone,
      body: text,
      parts: smsParts(text),
      language: s.language,
      origin: "test",
      channel: cfg.channel,
      state: result.state,
      error: result.error,
      createdBy: user.id,
    });
    this.realtime.notifyAll("contacts");
    return this.get(id);
  }

  private query() {
    return smsQuery(this.database.db);
  }

  private toDto(r: SmsRow): SmsDto {
    return {
      id: r.m.id,
      clientId: r.m.clientId,
      clientName: r.m.clientId ? r.clientName : null,
      policyNumber: r.policyNumber,
      phone: r.m.phone,
      body: r.m.body,
      parts: r.m.parts,
      templateCode: r.m.templateCode,
      language: r.m.language,
      origin: r.m.origin,
      state: r.m.state,
      error: r.m.error,
      resent: r.resent,
      createdAt: r.m.createdAt.toISOString(),
      createdByName: r.by,
    };
  }

  async get(id: string): Promise<SmsDto> {
    const [r] = await this.query().where(eq(schema.smsMessages.id, id));
    if (!r) throw new ApiException("NOT_FOUND");
    return this.toDto(r);
  }

  /** The latest messages, for the manager's settings page. */
  async list(): Promise<SmsDto[]> {
    const rows = await this.query().orderBy(desc(schema.smsMessages.createdAt)).limit(100);
    return rows.map((r) => this.toDto(r));
  }

  // ---------------------------------------------------------------- jobs (every minute, sms-jobs.ts)

  /** Asks the phone what became of the messages not settled yet, each the way it went. Returns how many changed. */
  async pollStates(now = new Date()): Promise<number> {
    const s = await this.row();
    const configs: Record<SmsMode, GatewayConfig | null> = { local: this.config(s, "local"), cloud: this.config(s, "cloud") };
    const ways = (Object.keys(configs) as SmsMode[]).filter((c) => configs[c]);
    if (!ways.length) return 0;
    const db = this.database.db;
    const m = schema.smsMessages;
    const open = await db
      .select({ id: m.id, state: m.state, error: m.error, channel: m.channel })
      .from(m)
      .where(
        sql`${m.channel} IN (${sql.join(
          ways.map((w) => sql`${w}`),
          sql`, `,
        )})
          AND ${m.createdAt} > ${new Date(now.getTime() - POLL_DAYS * 86_400_000)}
          AND (${m.state} IN ('pending', 'processed') OR (${m.state} = 'sent' AND ${m.createdAt} > ${new Date(now.getTime() - 86_400_000)}))`,
      )
      .orderBy(m.updatedAt)
      .limit(POLL_BATCH);
    let changed = 0;
    const down = new Set<SmsMode>();
    for (const row of open) {
      const cfg = configs[row.channel];
      if (!cfg || down.has(row.channel)) continue;
      let status: Awaited<ReturnType<typeof gatewayStatus>>;
      try {
        status = await gatewayStatus(cfg, row.id);
      } catch (e) {
        if (!(e instanceof GatewayError)) throw e;
        down.add(row.channel); // the phone (or the cloud) does not answer: next minute
        continue;
      }
      // Never backwards (a late "sent" after "delivered"); "failed" is final.
      if (status && status.state !== row.state && (RANK[status.state] > RANK[row.state] || status.state === "failed")) {
        await db.update(m).set({ state: status.state, error: status.error ?? row.error, updatedAt: now }).where(eq(m.id, row.id));
        changed++;
      } else {
        await db.update(m).set({ updatedAt: now }).where(eq(m.id, row.id));
      }
    }
    if (changed) this.realtime.notifyAll("contacts");
    return changed;
  }

  /**
   * Through the cloud, the service keeps a message until the phone takes it. One still waiting after
   * an hour (and still valid, 24 hours): the phone is off or without internet. The manager is told,
   * once a day. Returns whether a message went to the manager.
   */
  async checkCloudOffline(now = new Date()): Promise<boolean> {
    if (await this.clock.doubtful()) return false;
    const m = schema.smsMessages;
    const [waiting] = await this.database.db
      .select({ n: sql<number>`count(*)::int` })
      .from(m)
      .where(
        sql`${m.channel} = 'cloud' AND ${m.state} = 'pending'
          AND ${m.createdAt} < ${new Date(now.getTime() - OFFLINE_AFTER_MS)} AND ${m.createdAt} > ${new Date(now.getTime() - 86_400_000)}`,
      );
    if (!waiting?.n) return false;
    return this.alertManager("offline", localClock(now).day, "sms_phone_offline", { count: waiting.n });
  }

  /**
   * The daily reminders (owner decision 08/12/2026): once live, on working days from the manager's
   * hour, renewals ending within N days and instalments due within M days, each one once, at most
   * 200 a day. When the phone does not answer, nothing is marked done: the next minute tries again,
   * and the manager is told once that day.
   */
  async runAuto(now = new Date()): Promise<AutoRun> {
    const result: AutoRun = { reason: null, sent: 0, skipped: 0, failed: 0 };
    const db = this.database.db;
    const s = await this.row();
    const cfg = this.config(s);
    if (!s.autoEnabled || !cfg) return { ...result, reason: "off" };
    if (await this.clock.doubtful()) return { ...result, reason: "clock" };
    const [info] = await db.select({ mode: schema.systemInfo.historicalMode }).from(schema.systemInfo);
    if (info?.mode !== "locked") return { ...result, reason: "historical" };
    const clock = localClock(now);
    const today = clock.day;
    if (clock.time < s.autoTime) return { ...result, reason: "early" };
    const [agency] = await db.select({ days: schema.agencySettings.workDays }).from(schema.agencySettings).where(eq(schema.agencySettings.id, 1));
    if (!agency?.days.includes(isoWeekday(today))) return { ...result, reason: "not_working_day" };

    const runs = schema.jobRuns;
    const [run] = await db.select().from(runs).where(and(eq(runs.job, SMS_AUTO_JOB), eq(runs.runDate, today)));
    if (run?.finishedAt) return { ...result, reason: "done" };
    if (!run) await db.insert(runs).values({ job: SMS_AUTO_JOB, runDate: today, details: {} }).onConflictDoNothing();

    const done = await db.execute<{ n: string }>(sql`
      SELECT count(*) AS n FROM sms_messages
      WHERE origin = 'auto' AND (created_at AT TIME ZONE 'Africa/Casablanca')::date = ${today}::date`);
    let room = SMS_AUTO_DAILY_LIMIT - Number(done.rows[0]?.n ?? 0);

    const due = await db.execute<{ key: string; template: "renewal" | "instalment"; client_id: string; policy_id: string; instalment_id: string | null; phone: string }>(sql`
      SELECT * FROM (
        SELECT 'renewal:' || pp.id AS key, 'renewal' AS template, c.id AS client_id, p.id AS policy_id, NULL::uuid AS instalment_id, c.phone, pp.end_date AS day
        FROM policy_periods pp JOIN policies p ON p.id = pp.policy_id JOIN clients c ON c.id = p.client_id
        WHERE pp.validity_status = 'active' AND pp.end_date BETWEEN ${today}::date AND ${addDays(today, s.renewalDays)}::date
          AND NOT EXISTS (SELECT 1 FROM policy_periods n WHERE n.policy_id = pp.policy_id AND n.seq > pp.seq)
          AND NOT EXISTS (SELECT 1 FROM policies r WHERE r.replaces_policy_id = p.id)
        UNION ALL
        SELECT 'instalment:' || i.id, 'instalment', c.id, p.id, i.id, c.phone, i.due_date
        FROM installments i JOIN policies p ON p.id = i.policy_id JOIN clients c ON c.id = p.client_id
        WHERE i.status IN ('pending', 'partial') AND i.due_date BETWEEN ${today}::date AND ${addDays(today, s.instalmentDays)}::date
      ) q
      WHERE NOT EXISTS (SELECT 1 FROM sms_messages m WHERE m.auto_key = q.key)
      ORDER BY q.day, q.key`);

    for (const item of due.rows) {
      if (room <= 0) break;
      const phone = toSmsNumber(item.phone);
      if (phone === null || phone === "landline") {
        result.skipped++;
        continue;
      }
      const m = await this.contacts.compose(db, { clientId: item.client_id, policyId: item.policy_id, template: item.template, language: s.language, ...(item.instalment_id ? { instalmentId: item.instalment_id } : {}) });
      const id = autoMessageId(item.key);
      let sent: { state: SmsState; error: string | null };
      try {
        sent = await gatewaySend(cfg, { id, phone, text: m.text });
      } catch (e) {
        if (!(e instanceof GatewayError)) throw e;
        if (e.blocksAll) {
          this.logger.warn(`automatic SMS stopped (${cfg.channel}): ${e.message}`);
          await this.alertManager("unreachable", today, cfg.channel === "cloud" ? "sms_cloud_unreachable" : "sms_phone_unreachable", { error: e.message.slice(0, 300) });
          if (result.sent) this.realtime.notifyAll("contacts");
          return { ...result, reason: "unreachable" };
        }
        // This message only (its number, for instance): written as failed, not tried again.
        sent = { state: "failed", error: e.message.slice(0, 500) };
        result.failed++;
      }
      await this.write(m, { id, phone, channel: cfg.channel, origin: "auto", autoKey: item.key, createdBy: null }, sent);
      if (sent.state !== "failed") result.sent++;
      room--;
    }
    await db
      .update(runs)
      .set({ finishedAt: new Date(), details: { sent: result.sent, skipped: result.skipped, failed: result.failed } })
      .where(and(eq(runs.job, SMS_AUTO_JOB), eq(runs.runDate, today)));
    if (result.sent || result.failed) {
      this.realtime.notifyAll("contacts");
      this.logger.log(`${result.sent} automatic SMS handed to the phone`);
    }
    return result;
  }

  /**
   * Once a day at most for each kind: the manager learns the phone (or the cloud) does not answer or
   * refuses the password ("unreachable"), or that the phone did not take its messages ("offline").
   */
  private async alertManager(kind: "unreachable" | "offline", today: string, event: string, params: Record<string, unknown>): Promise<boolean> {
    const column = kind === "offline" ? schema.smsSettings.offlineAlertDay : schema.smsSettings.alertDay;
    let managerId = null as string | null;
    await this.database.db.transaction(async (tx) => {
      const claimed = await tx
        .update(schema.smsSettings)
        .set(kind === "offline" ? { offlineAlertDay: today } : { alertDay: today })
        .where(and(eq(schema.smsSettings.id, 1), sql`${column} IS DISTINCT FROM ${today}::date`))
        .returning({ id: schema.smsSettings.id });
      if (!claimed.length) return;
      managerId = await messageManager(this.messages, tx, event, params);
    });
    if (managerId) this.messages.notify([managerId]);
    return managerId !== null;
  }
}
