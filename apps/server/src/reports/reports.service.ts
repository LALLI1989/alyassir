import { Inject, Injectable } from "@nestjs/common";
import { asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { schema } from "@alyassir/db";
import { businessDay, canSeeSafeAndBank, periodRange } from "@alyassir/domain";
import {
  REPORT_MAX_ROWS,
  type ExcelFileDto,
  type ReportCode,
  type ReportDto,
  type ReportRequest,
  type ReportsIndexDto,
} from "@alyassir/shared";
import { AccessService } from "../common/access.service";
import type { AuthUser } from "../common/context";
import { ApiException } from "../common/errors";
import { DatabaseService } from "../database.service";
import { REPORTS, visibleAccounts, type ReportDef, type Visibility } from "./definitions";
import { agencyLines, toExcel, type ExcelAgency } from "./excel";
import { tr, word, type Lang } from "./texts";

type Row = Record<string, unknown>;

/** "2026-10-01" -> "01/10/2026", as on the screens (SPEC 1). */
const dmy = (day: string) => day.split("-").reverse().join("/");

/**
 * Reports (SPEC 19): computed and written out in the chosen language by the server; the screen
 * shows them, prints them (PDF) and saves them (Excel). Reading only, nothing is changed.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  visibility(user: AuthUser): Visibility {
    const can = (c: Parameters<AccessService["has"]>[1]) => this.access.has(user, c);
    const vault = canSeeSafeAndBank({ role: user.role, isSupervisor: user.isSupervisor, granted: user.permissions });
    return { can, vault, drawer: vault || can("drawer_balance.view"), manager: user.role === "manager" };
  }

  /** The most rows shown (tests use fewer). */
  maxRows = REPORT_MAX_ROWS;

  private def(user: AuthUser, code: string): ReportDef {
    const def = REPORTS.find((r) => r.code === code);
    if (!def) throw new ApiException("NOT_FOUND");
    if (!def.allowed(this.visibility(user))) throw new ApiException("FORBIDDEN");
    return def;
  }

  async index(user: AuthUser): Promise<ReportsIndexDto> {
    const seen = this.visibility(user);
    const reports = REPORTS.filter((r) => r.allowed(seen)).map((r) => ({
      code: r.code,
      filters: r.filters,
      statuses: r.statuses?.values ?? [],
      statusPrefix: r.statuses?.prefix ?? null,
      accounts: r.filters.includes("account") ? visibleAccounts(seen) : [],
    }));
    const db = this.database.db;
    const [insurers, types, users, responsibles] = await Promise.all([
      db.select({ id: schema.insurers.id, name: schema.insurers.name }).from(schema.insurers).orderBy(asc(schema.insurers.name)),
      db
        .select({ id: schema.insuranceTypes.id, insurerId: schema.insuranceTypes.insurerId, name: schema.insuranceTypes.name })
        .from(schema.insuranceTypes)
        .orderBy(asc(schema.insuranceTypes.name)),
      db.select({ id: schema.users.id, name: schema.users.displayName }).from(schema.users).where(isNull(schema.users.archivedAt)).orderBy(asc(schema.users.displayName)),
      db.execute<{ id: string; name: string }>(sql`
        SELECT c.id, CASE WHEN c.kind = 'company' AND c.company_name IS NOT NULL THEN c.company_name ELSE c.full_name END AS name
        FROM clients c WHERE EXISTS (SELECT 1 FROM policies p WHERE p.responsible_client_id = c.id) ORDER BY 2`),
    ]);
    return {
      reports,
      canExport: this.access.has(user, "export"),
      insurers,
      types,
      users,
      responsibles: responsibles.rows.map((r) => ({ id: r.id, name: r.name })),
      defaultPeriod: periodRange("month", businessDay(new Date())),
    };
  }

  async run(user: AuthUser, code: string, req: ReportRequest): Promise<ReportDto> {
    const def = this.def(user, code);
    // The statement is one client's (10/12/2026): no client, nothing to show.
    if (def.filters.includes("client") && !req.clientId) throw new ApiException("VALIDATION", { fields: { clientId: "required" } });
    const lang: Lang = req.language;
    const today = businessDay(new Date());
    const period = periodRange("month", today);
    const full = { ...req, from: req.from ?? period.from, to: req.to ?? period.to };
    const input = { req: full, seen: this.visibility(user), today };
    const res = await this.database.db.execute<Row>(def.query({ ...input, limit: this.maxRows + 1 }));
    const truncated = res.rows.length > this.maxRows;
    const raw = truncated ? res.rows.slice(0, this.maxRows) : res.rows;

    const rows = raw.map((r) => {
      const out: ReportDto["rows"][number] = {};
      for (const c of def.columns) {
        const v = r[c.key];
        if (v === null || v === undefined) out[c.key] = null;
        else if (c.type === "money" || c.type === "number") out[c.key] = Number(v);
        else if (c.format) out[c.key] = c.format(String(v), lang);
        else if (c.words) out[c.key] = word(lang, c.words, String(v));
        else out[c.key] = String(v);
      }
      return out;
    });
    const summed = def.columns.filter((x) => (typeof x.total === "function" ? x.total(full) : x.total)).map((c) => c.key);
    const by = def.summary?.by;
    // Too long for the screen: the database counts every row, so the totals stay true (owner decision 01/01/2027).
    const whole = truncated
      ? await this.whole(def.query({ ...input, limit: null }), summed, by)
      : {
          rows: rows.length,
          totals: Object.fromEntries(summed.map((key) => [key, rows.reduce((n, r) => n + (typeof r[key] === "number" ? (r[key] as number) : 0), 0)])),
          counts: by ? raw.reduce<Record<string, number>>((n, r) => ({ ...n, [String(r[by])]: (n[String(r[by])] ?? 0) + 1 }), {}) : {},
        };

    return {
      code: def.code,
      title: tr(lang, `reports.titles.${def.code}`),
      subtitle: await this.subtitle(def, full, lang),
      summary: def.summary ? def.summary.line((value) => whole.counts[value] ?? 0, lang, full) : null,
      columns: def.columns.map((c) => ({ key: c.key, label: tr(lang, `reports.columns.${c.key}`), type: c.type })),
      rows,
      totals: whole.totals,
      truncated,
      rowCount: whole.rows,
      generatedAt: new Date().toISOString(),
    };
  }

  /** Totals, and rows per value of `by`, over every row of a report. The keys come from definitions.ts. */
  private async whole(query: SQL, summed: string[], by: string | undefined): Promise<{ rows: number; totals: Record<string, number>; counts: Record<string, number> }> {
    const db = this.database.db;
    const name = (key: string) => sql.raw(`"${key}"`);
    const sums = summed.map((key) => sql`, coalesce(sum(q.${name(key)}), 0) AS ${name(key)}`);
    const [line] = (await db.execute<Row>(sql`SELECT count(*) AS "#" ${sql.join(sums, sql``)} FROM (${query}) q`)).rows;
    const groups = by ? (await db.execute<{ value: string; n: string }>(sql`SELECT q.${name(by)}::text AS value, count(*) AS n FROM (${query}) q GROUP BY 1`)).rows : [];
    return {
      rows: Number(line?.["#"] ?? 0),
      totals: Object.fromEntries(summed.map((key) => [key, Number(line?.[key] ?? 0)])),
      counts: Object.fromEntries(groups.map((g) => [g.value, Number(g.n)])),
    };
  }

  async excel(user: AuthUser, code: ReportCode, req: ReportRequest): Promise<ExcelFileDto> {
    const report = await this.run(user, code, req);
    const stamp = businessDay(new Date());
    return { fileName: `${code}-${stamp}.xlsx`, dataBase64: (await toExcel(report, req.language, await this.agency(req.language))).toString("base64") };
  }

  /** The agency's header for the Excel file (10/12/2026): the settings as they are now. */
  private async agency(lang: Lang): Promise<ExcelAgency | null> {
    const [a] = await this.database.db.select().from(schema.agencySettings).where(eq(schema.agencySettings.id, 1));
    if (!a) return null;
    return { lines: agencyLines(a, lang), logo: a.logo && a.logoType ? { data: a.logo, type: a.logoType } : null };
  }

  /** The filters applied, written out for the header of the printed report and of the Excel file. */
  private async subtitle(def: ReportDef, req: ReportRequest & { from: string; to: string }, lang: Lang): Promise<string> {
    const parts: string[] = [];
    if (def.filters.includes("period")) parts.push(tr(lang, "reports.periodLine", { from: dmy(req.from), to: dmy(req.to) }));
    const name = async (table: string, column: string, id: string) => {
      const res = await this.database.db.execute<{ n: string }>(sql`SELECT ${sql.raw(column)} AS n FROM ${sql.raw(table)} WHERE id = ${id}`);
      return res.rows[0]?.n ?? "";
    };
    if (req.insurerId && def.filters.includes("insurer")) parts.push(`${tr(lang, "reports.filters.insurer")}: ${await name("insurers", "name", req.insurerId)}`);
    if (req.typeId && def.filters.includes("type")) parts.push(`${tr(lang, "reports.filters.type")}: ${await name("insurance_types", "name", req.typeId)}`);
    if (req.status && def.statuses) parts.push(`${tr(lang, "reports.filters.status")}: ${word(lang, def.statuses.prefix, req.status)}`);
    if (req.userId && def.filters.includes("user")) parts.push(`${tr(lang, "reports.filters.user")}: ${await name("users", "display_name", req.userId)}`);
    if (req.account && def.filters.includes("account")) parts.push(`${tr(lang, "reports.filters.account")}: ${word(lang, "finance.accounts", req.account)}`);
    if (req.method && def.filters.includes("method")) parts.push(`${tr(lang, "reports.filters.method")}: ${word(lang, "finance.methods", req.method)}`);
    if (req.origin && def.filters.includes("origin")) parts.push(`${tr(lang, "reports.filters.origin")}: ${word(lang, "reports.origins", req.origin)}`);
    if (def.filters.includes("commission")) parts.push(`${tr(lang, "reports.filters.commission")}: ${word(lang, "reports.commissionModes", req.commission ?? "computed")}`);
    if (req.responsibleClientId && def.filters.includes("responsible")) parts.push(`${tr(lang, "reports.filters.responsible")}: ${await name("clients", "full_name", req.responsibleClientId)}`);
    if (req.clientId && def.filters.includes("client")) {
      const res = await this.database.db.execute<{ n: string; id_number: string }>(sql`
        SELECT CASE WHEN kind = 'company' AND company_name IS NOT NULL THEN company_name ELSE full_name END AS n, id_number FROM clients WHERE id = ${req.clientId}`);
      const c = res.rows[0];
      if (c) parts.push(`${tr(lang, "reports.filters.client")}: ${c.n} (${c.id_number})`);
    }
    return parts.join(" · ");
  }
}
