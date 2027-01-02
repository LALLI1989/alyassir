/**
 * The reports of SPEC 19 (plus "insurer_remittance", 03/12/2026, and the two ACAPS registers, 05/12/2026): who may
 * open each one, its filters, its columns and its query. Every query reads only; amounts stay integer cents. No
 * profits or insurer debts; the one commission is the production register's column, from the type's rate.
 */
import { sql, type SQL } from "drizzle-orm";
import { tr, word, type Lang } from "./texts";
import type { PermissionCode, ReportCode, ReportColumnType, ReportFilter, ReportRequest } from "@alyassir/shared";

export interface ColumnDef {
  key: string;
  type: ReportColumnType;
  /** Translate the stored code with this prefix of the interface texts (statuses, methods…). */
  words?: string;
  /** Write a stored value out in the chosen language (when one prefix is not enough). */
  format?: (value: string, lang: Lang) => string;
  /** Sum this column in the totals line (a function: only for some filters). */
  total?: boolean | ((req: QueryInput["req"]) => boolean);
}

/** "prefix:code" values: a list item with a code is translated, one without keeps its name. */
const listItem = (prefix: string) => (v: string, lang: Lang) => (v.startsWith("code:") ? word(lang, prefix, v.slice(5)) : v.replace(/^name:/, ""));

/** Which accounts the user may see: drawer (balance permission) and safe/bank (manager and named supervisors). */
export interface Visibility {
  drawer: boolean;
  vault: boolean;
  manager: boolean;
  can: (code: PermissionCode) => boolean;
}

export interface QueryInput {
  req: ReportRequest & { from: string; to: string };
  seen: Visibility;
  today: string;
  /** null: every row (for the totals of a report too long for the screen). */
  limit: number | null;
}

export interface ReportDef {
  code: ReportCode;
  /** May this user open the report (on top of "reports: view")? */
  allowed: (v: Visibility) => boolean;
  filters: ReportFilter[];
  statuses?: { prefix: string; values: string[] };
  columns: ColumnDef[];
  query: (q: QueryInput) => SQL;
  /** One line above the table, from how many rows carry each value of the column `by`. */
  summary?: { by: string; line: (count: (value: string) => number, lang: Lang, req: QueryInput["req"]) => string | null };
}

const CLIENT = sql.raw(`CASE WHEN c.kind = 'company' AND c.company_name IS NOT NULL THEN c.company_name ELSE c.full_name END`);
const DAY = (col: string) => sql.raw(`to_char(${col}, 'YYYY-MM-DD')`);
const AT = (col: string) => sql.raw(`to_char(${col} AT TIME ZONE 'Africa/Casablanca', 'YYYY-MM-DD HH24:MI')`);
const LOCAL_DAY = (col: string) => sql.raw(`(${col} AT TIME ZONE 'Africa/Casablanca')::date`);

function where(parts: (SQL | false | "" | undefined | null)[]): SQL {
  const list = parts.filter((p): p is SQL => p instanceof Object);
  return list.length ? sql.join(list, sql` AND `) : sql`true`;
}

/** Phase 7: only what was entered in historical mode, or only live work. */
const origin = (col: string, q: QueryInput): SQL | false =>
  q.req.origin === "historical" ? sql.raw(`${col}`) : q.req.origin === "live" ? sql.raw(`NOT ${col}`) : false;

const between = (col: SQL, q: QueryInput) => sql`${col} BETWEEN ${q.req.from}::date AND ${q.req.to}::date`;

/** The accounts a movement report may show for this user. */
export function visibleAccounts(v: Visibility): ("drawer" | "safe" | "bank")[] {
  if (v.vault) return ["drawer", "safe", "bank"];
  return v.drawer ? ["drawer"] : [];
}

function accountFilter(col: SQL, q: QueryInput): SQL {
  const seen = visibleAccounts(q.seen);
  const chosen = q.req.account && seen.includes(q.req.account) ? [q.req.account] : seen;
  return sql`${col} IN (${sql.join(
    chosen.map((a) => sql`${a}`),
    sql`, `,
  )})`;
}

const both = (a: PermissionCode, b?: PermissionCode) => (v: Visibility) => v.can("reports.view") && v.can(a) && (!b || v.can(b));

/** The operations that create a period: their premium is the period's amount, their date of effect its start. */
const PERIOD_OPS = sql.raw(`('new_issue', 'renewal', 'policy_change')`);
/** Every production act of the register; annulments and cancellations have their own report. */
const PRODUCTION_OPS = sql.raw(`('new_issue', 'renewal', 'policy_change', 'vehicle_change', 'plate_change', 'duplicate', 'fleet_add_vehicle', 'fleet_remove_vehicle')`);
/** The day the money of a payment came in: its drawer or bank movement (cash on receipt, others on confirmation). */
const MONEY_IN = sql.raw(
  `coalesce((SELECT max(ft.business_date) FROM financial_transactions ft WHERE ft.payment_id = pm.id AND ft.amount_cents > 0 AND ft.reverses_transaction_id IS NULL), pm.received_on)`,
);

export const REPORTS: ReportDef[] = [
  {
    code: "policies",
    allowed: both("policies.view"),
    filters: ["period", "insurer", "type", "status", "user", "origin"],
    statuses: { prefix: "policies.validities", values: ["active", "expired", "annulled", "cancelled"] },
    columns: [
      { key: "startDate", type: "date" },
      { key: "policyNumber", type: "code" },
      { key: "client", type: "text" },
      { key: "insurer", type: "text" },
      { key: "type", type: "text" },
      { key: "operation", type: "text", words: "policies.periodOps" },
      { key: "endDate", type: "date" },
      { key: "amount", type: "money", total: true },
      { key: "validity", type: "text", words: "policies.validities" },
      { key: "collection", type: "text", words: "finance.collection" },
      { key: "user", type: "text" },
    ],
    query: (q) => sql`
      SELECT * FROM (
        SELECT ${DAY("pp.start_date")} AS "startDate", p.policy_number AS "policyNumber", ${CLIENT} AS client, i.name AS insurer, t.name AS type,
          pp.operation, ${DAY("pp.end_date")} AS "endDate", pp.total_amount_cents AS amount,
          CASE WHEN pp.validity_status <> 'active' THEN pp.validity_status WHEN pp.end_date < ${q.today}::date THEN 'expired' ELSE 'active' END AS validity,
          pp.collection_status AS collection, u.display_name AS "user", pp.start_date AS s, p.insurer_id, p.insurance_type_id, pp.created_by, pp.is_historical
        FROM policy_periods pp JOIN policies p ON p.id = pp.policy_id JOIN clients c ON c.id = p.client_id
        JOIN insurers i ON i.id = p.insurer_id JOIN insurance_types t ON t.id = p.insurance_type_id
        LEFT JOIN users u ON u.id = pp.created_by
      ) x
      WHERE ${where([
        origin("x.is_historical", q),
        between(sql`x.s`, q),
        q.req.insurerId && sql`x.insurer_id = ${q.req.insurerId}`,
        q.req.typeId && sql`x.insurance_type_id = ${q.req.typeId}`,
        q.req.status && sql`x.validity = ${q.req.status}`,
        q.req.userId && sql`x.created_by = ${q.req.userId}`,
      ])}
      ORDER BY x.s, x."policyNumber" LIMIT ${q.limit}`,
  },
  {
    // Owner decision 10/12/2026: the periods ending in the chosen days, renewed or not. Renewed as in the
    // reminders: a later period of the same policy, or a policy that replaces it (policy change, from E+2).
    // Annulled and cancelled periods are left out. The rate counts only the periods already ended.
    code: "renewals",
    allowed: both("policies.view", "clients.view"),
    filters: ["period", "insurer", "type", "status"],
    statuses: { prefix: "reports.renewalStatus", values: ["renewed", "not_renewed", "upcoming"] },
    columns: [
      { key: "endDate", type: "date" },
      { key: "policyNumber", type: "code" },
      { key: "client", type: "text" },
      { key: "phone", type: "code" },
      { key: "insurer", type: "text" },
      { key: "type", type: "text" },
      { key: "amount", type: "money", total: true },
      { key: "renewal", type: "text", words: "reports.renewalStatus" },
    ],
    query: (q) => sql`
      SELECT * FROM (
        SELECT ${DAY("pp.end_date")} AS "endDate", p.policy_number AS "policyNumber", ${CLIENT} AS client, c.phone, i.name AS insurer, t.name AS type,
          pp.total_amount_cents AS amount,
          CASE
            WHEN EXISTS (SELECT 1 FROM policy_periods n WHERE n.policy_id = pp.policy_id AND n.seq > pp.seq)
              OR EXISTS (SELECT 1 FROM policies r WHERE r.replaces_policy_id = p.id) THEN 'renewed'
            WHEN pp.end_date < ${q.today}::date THEN 'not_renewed'
            ELSE 'upcoming'
          END AS renewal,
          pp.end_date AS e, p.insurer_id, p.insurance_type_id
        FROM policy_periods pp JOIN policies p ON p.id = pp.policy_id JOIN clients c ON c.id = p.client_id
        JOIN insurers i ON i.id = p.insurer_id JOIN insurance_types t ON t.id = p.insurance_type_id
        WHERE pp.validity_status = 'active'
      ) x
      WHERE ${where([
        between(sql`x.e`, q),
        q.req.insurerId && sql`x.insurer_id = ${q.req.insurerId}`,
        q.req.typeId && sql`x.insurance_type_id = ${q.req.typeId}`,
        q.req.status && sql`x.renewal = ${q.req.status}`,
      ])}
      ORDER BY x.e, x."policyNumber" LIMIT ${q.limit}`,
    summary: {
      by: "renewal",
      line: (count, lang, req) => {
        if (req.status) return null;
        // Decided: renewed (even before the end) or ended without renewal; the others are left out of the rate.
        const renewed = count("renewed");
        const decided = renewed + count("not_renewed");
        return decided === 0 ? null : tr(lang, "reports.renewalRate", { renewed, decided, upcoming: count("upcoming"), rate: Math.round((renewed * 100) / decided) });
      },
    },
  },
  {
    // Owner decision 10/12/2026: the "policies" report summed up by insurer and type, on the same rows (the
    // periods that start in the chosen days), so the two totals agree. No commission (SPEC 2, 19).
    code: "production_summary",
    allowed: both("policies.view"),
    filters: ["period", "insurer", "origin"],
    columns: [
      { key: "insurer", type: "text" },
      { key: "type", type: "text" },
      { key: "newIssues", type: "number", total: true },
      { key: "renewals", type: "number", total: true },
      { key: "changes", type: "number", total: true },
      { key: "periods", type: "number", total: true },
      { key: "stopped", type: "number", total: true },
      { key: "amount", type: "money", total: true },
    ],
    query: (q) => sql`
      SELECT i.name AS insurer, t.name AS type,
        count(*) FILTER (WHERE pp.operation = 'new_issue')::int AS "newIssues",
        count(*) FILTER (WHERE pp.operation = 'renewal')::int AS renewals,
        count(*) FILTER (WHERE pp.operation = 'policy_change')::int AS changes,
        count(*)::int AS periods,
        count(*) FILTER (WHERE pp.validity_status <> 'active')::int AS stopped,
        sum(pp.total_amount_cents)::bigint AS amount
      FROM policy_periods pp JOIN policies p ON p.id = pp.policy_id
      JOIN insurers i ON i.id = p.insurer_id JOIN insurance_types t ON t.id = p.insurance_type_id
      WHERE ${where([
        origin("pp.is_historical", q),
        between(sql`pp.start_date`, q),
        q.req.insurerId && sql`p.insurer_id = ${q.req.insurerId}`,
      ])}
      GROUP BY i.name, t.name
      ORDER BY i.name, t.name LIMIT ${q.limit}`,
  },
  {
    code: "payments",
    allowed: both("payments.view"),
    filters: ["period", "insurer", "method", "status", "user", "origin"],
    statuses: { prefix: "finance.paymentStatus", values: ["collected", "in_collection", "confirmed", "rejected", "cancelled"] },
    columns: [
      { key: "date", type: "date" },
      { key: "receipt", type: "code" },
      { key: "client", type: "text" },
      { key: "policyNumber", type: "code" },
      { key: "insurer", type: "text" },
      { key: "method", type: "text", words: "finance.methods" },
      { key: "amount", type: "money", total: true },
      { key: "status", type: "text", words: "finance.paymentStatus" },
      { key: "user", type: "text" },
    ],
    query: (q) => sql`
      SELECT ${DAY("pm.received_on")} AS date, r.number AS receipt, ${CLIENT} AS client, p.policy_number AS "policyNumber", i.name AS insurer,
        pm.method, pm.amount_cents AS amount, pm.status, u.display_name AS "user"
      FROM payments pm JOIN policies p ON p.id = pm.policy_id JOIN clients c ON c.id = pm.client_id JOIN insurers i ON i.id = p.insurer_id
      LEFT JOIN receipts r ON r.id = pm.receipt_id LEFT JOIN users u ON u.id = pm.received_by
      WHERE ${where([
        origin("pm.is_historical", q),
        between(sql`pm.received_on`, q),
        q.req.insurerId && sql`p.insurer_id = ${q.req.insurerId}`,
        q.req.method && sql`pm.method = ${q.req.method}`,
        q.req.status && sql`pm.status = ${q.req.status}`,
        q.req.userId && sql`pm.received_by = ${q.req.userId}`,
      ])}
      ORDER BY pm.received_on, pm.created_at LIMIT ${q.limit}`,
  },
  {
    code: "dues",
    // Instalments need "payments: view", debts "debts: view" (as the reminders do).
    allowed: (v) => v.can("reports.view") && (v.can("payments.view") || v.can("debts.view")),
    filters: ["period", "insurer", "status", "responsible"],
    statuses: { prefix: "reports.dueStatus", values: ["open", "settled"] },
    columns: [
      { key: "date", type: "date" },
      { key: "kind", type: "text", words: "reports.dueKinds" },
      { key: "client", type: "text" },
      { key: "policyNumber", type: "code" },
      {
        key: "detail",
        type: "text",
        format: (v, lang) => (v.startsWith("source:") ? word(lang, "finance.debtSources", v.slice(7)) : tr(lang, "reports.instalmentNo", { n: v })),
      },
      { key: "amount", type: "money", total: true },
      { key: "paid", type: "money", total: true },
      { key: "remaining", type: "money", total: true },
      {
        key: "status",
        type: "text",
        format: (v, lang) => (v.startsWith("debt:") ? word(lang, "finance.debtStatus", v.slice(5)) : word(lang, "finance.instalmentStatus", v.replace(/^instalment:/, ""))),
      },
      // The client who answers for the debt (owner decision 03/12/2026).
      { key: "responsible", type: "text" },
    ],
    query: (q) => {
      const parts: SQL[] = [];
      if (q.seen.can("payments.view"))
        parts.push(sql`
          SELECT i.due_date AS d, 'instalment' AS kind, ${CLIENT} AS client, p.policy_number AS "policyNumber", i.seq::text AS detail,
            i.amount_cents AS amount, i.paid_cents AS paid, CASE WHEN i.status IN ('pending', 'partial') THEN i.amount_cents - i.paid_cents ELSE 0 END AS remaining,
            'instalment:' || i.status AS status, i.status IN ('pending', 'partial') AS open, p.insurer_id, p.responsible_client_id AS rid
          FROM installments i JOIN policies p ON p.id = i.policy_id JOIN clients c ON c.id = p.client_id`);
      if (q.seen.can("debts.view"))
        parts.push(sql`
          SELECT d.debt_date AS d, 'debt' AS kind, ${CLIENT} AS client, p.policy_number AS "policyNumber", 'source:' || d.source AS detail,
            d.amount_cents AS amount, d.paid_cents AS paid, CASE WHEN d.status = 'open' THEN d.amount_cents - d.paid_cents - d.written_off_cents ELSE 0 END AS remaining,
            'debt:' || d.status AS status, d.status = 'open' AS open, p.insurer_id, p.responsible_client_id AS rid
          FROM debts d JOIN clients c ON c.id = d.client_id LEFT JOIN policies p ON p.id = d.policy_id`);
      return sql`
        SELECT ${DAY("x.d")} AS date, x.kind, x.client, x."policyNumber", x.detail, x.amount, x.paid, x.remaining, x.status,
          (SELECT CASE WHEN rc.kind = 'company' AND rc.company_name IS NOT NULL THEN rc.company_name ELSE rc.full_name END FROM clients rc WHERE rc.id = x.rid) AS responsible
        FROM (${sql.join(parts, sql` UNION ALL `)}) x
        WHERE ${where([
          between(sql`x.d`, q),
          q.req.insurerId && sql`x.insurer_id = ${q.req.insurerId}`,
          q.req.responsibleClientId && sql`x.rid = ${q.req.responsibleClientId}`,
          q.req.status === "open" && sql`x.open`,
          q.req.status === "settled" && sql`NOT x.open`,
        ])}
        ORDER BY x.d, x.client LIMIT ${q.limit}`;
    },
  },
  {
    // Owner decision 10/12/2026: one client's policies, each period, with what was due, paid, in collection and
    // still owed. A payment counts where it went: the instalments and debts it settled (their period, oldest first),
    // and what it did not settle on its own period; so a renewed policy paid late shows the debt of the older period
    // settled. The totals are the policy pages'. Every debt belongs to a period. The policies whose debt the client
    // answers for are not here: they stay their holders' debts (03/12/2026).
    code: "client_statement",
    allowed: (v) => v.can("reports.view") && v.can("clients.view") && v.can("payments.view"),
    filters: ["client"],
    columns: [
      { key: "policyNumber", type: "code" },
      { key: "insurer", type: "text" },
      { key: "type", type: "text" },
      { key: "startDate", type: "date" },
      { key: "endDate", type: "date" },
      { key: "validity", type: "text", words: "policies.validities" },
      { key: "amount", type: "money", total: true },
      { key: "paid", type: "money", total: true },
      { key: "inCollection", type: "money", total: true },
      { key: "remaining", type: "money", total: true },
    ],
    query: (q) => sql`
      WITH pay AS (
        SELECT pm.id, pm.period_id, pm.amount_cents, pm.status = 'in_collection' AS pending
        FROM payments pm JOIN policies pq ON pq.id = pm.policy_id
        WHERE pq.client_id = ${q.req.clientId ?? null}::uuid AND pm.status IN ('collected', 'confirmed', 'in_collection')
      ),
      part AS (
        SELECT coalesce(ins.period_id, d.period_id) AS period_id, a.cents, py.pending
        FROM payment_allocations a JOIN pay py ON py.id = a.payment_id
        LEFT JOIN installments ins ON ins.id = a.installment_id LEFT JOIN debts d ON d.id = a.debt_id
        UNION ALL
        SELECT py.period_id, py.amount_cents - coalesce((SELECT sum(a.cents) FROM payment_allocations a WHERE a.payment_id = py.id), 0), py.pending
        FROM pay py
      )
      SELECT x.*, x.paid + x."inCollection" + x.remaining AS amount FROM (
        SELECT p.policy_number AS "policyNumber", i.name AS insurer, t.name AS type,
          ${DAY("pp.start_date")} AS "startDate", ${DAY("pp.end_date")} AS "endDate",
          CASE WHEN pp.validity_status <> 'active' THEN pp.validity_status WHEN pp.end_date < ${q.today}::date THEN 'expired' ELSE 'active' END AS validity,
          greatest(0, coalesce((SELECT sum(pt.cents) FROM part pt WHERE pt.period_id = pp.id AND NOT pt.pending), 0)
            - coalesce((SELECT sum(rf.amount_cents) FROM refunds rf WHERE rf.period_id = pp.id), 0)) AS paid,
          coalesce((SELECT sum(pt.cents) FROM part pt WHERE pt.period_id = pp.id AND pt.pending), 0) AS "inCollection",
          coalesce((SELECT sum(ins.amount_cents - ins.paid_cents) FROM installments ins WHERE ins.period_id = pp.id AND ins.status IN ('pending', 'partial')), 0)
            + coalesce((SELECT sum(d.amount_cents - d.paid_cents - d.written_off_cents) FROM debts d WHERE d.period_id = pp.id AND d.status = 'open'), 0) AS remaining,
          pp.start_date AS s
        FROM policy_periods pp JOIN policies p ON p.id = pp.policy_id
        JOIN insurers i ON i.id = p.insurer_id JOIN insurance_types t ON t.id = p.insurance_type_id
        WHERE p.client_id = ${q.req.clientId ?? null}::uuid
      ) x
      ORDER BY x.s, x."policyNumber" LIMIT ${q.limit}`,
  },
  {
    code: "accounts",
    allowed: (v) => v.can("reports.view") && (v.drawer || v.vault),
    filters: ["period", "account"],
    columns: [
      { key: "account", type: "text", words: "finance.accounts" },
      { key: "opening", type: "money" },
      { key: "moneyIn", type: "money", total: true },
      { key: "moneyOut", type: "money", total: true },
      { key: "closingBalance", type: "money" },
      { key: "current", type: "money" },
    ],
    query: (q) => sql`
      SELECT a.code AS account,
        coalesce((SELECT sum(t.amount_cents) FROM financial_transactions t WHERE t.account_code = a.code AND t.business_date < ${q.req.from}::date), 0) AS opening,
        coalesce((SELECT sum(t.amount_cents) FROM financial_transactions t WHERE t.account_code = a.code AND t.amount_cents > 0 AND ${between(sql`t.business_date`, q)}), 0) AS "moneyIn",
        coalesce((SELECT -sum(t.amount_cents) FROM financial_transactions t WHERE t.account_code = a.code AND t.amount_cents < 0 AND ${between(sql`t.business_date`, q)}), 0) AS "moneyOut",
        coalesce((SELECT sum(t.amount_cents) FROM financial_transactions t WHERE t.account_code = a.code AND t.business_date <= ${q.req.to}::date), 0) AS "closingBalance",
        a.balance_cents AS current
      FROM accounts a WHERE ${accountFilter(sql`a.code`, q)} ORDER BY a.lock_order LIMIT ${q.limit}`,
  },
  {
    code: "movements",
    allowed: (v) => v.can("reports.view") && (v.drawer || v.vault),
    filters: ["period", "account", "user", "origin"],
    columns: [
      { key: "date", type: "date" },
      { key: "time", type: "datetime" },
      { key: "account", type: "text", words: "finance.accounts" },
      { key: "kind", type: "text", words: "cash.kinds" },
      { key: "moneyIn", type: "money", total: true },
      { key: "moneyOut", type: "money", total: true },
      { key: "user", type: "text" },
      { key: "note", type: "text" },
    ],
    query: (q) => sql`
      SELECT ${DAY("t.business_date")} AS date, ${AT("t.created_at")} AS time, t.account_code AS account,
        -- Without the safe and bank (SPEC 7.2, 17.4): the manager's moves of the drawer, nothing more (03/11/2026).
        CASE WHEN ${q.seen.vault} OR (t.transfer_id IS NULL AND t.insurer_payment_id IS NULL AND t.withdrawal_id IS NULL) THEN t.kind
             WHEN t.amount_cents > 0 THEN 'manager_in' ELSE 'manager_out' END AS kind,
        CASE WHEN t.amount_cents > 0 THEN t.amount_cents ELSE 0 END AS "moneyIn",
        CASE WHEN t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END AS "moneyOut",
        u.display_name AS "user",
        CASE WHEN ${q.seen.vault} OR (t.transfer_id IS NULL AND t.insurer_payment_id IS NULL AND t.withdrawal_id IS NULL) THEN t.note END AS note
      FROM financial_transactions t LEFT JOIN users u ON u.id = t.user_id
      WHERE ${where([
        origin("t.is_historical", q), between(sql`t.business_date`, q), accountFilter(sql`t.account_code`, q), q.req.userId && sql`t.user_id = ${q.req.userId}`])}
      ORDER BY t.business_date, t.id LIMIT ${q.limit}`,
  },
  {
    code: "insurer_withdrawals",
    allowed: (v) => v.can("reports.view") && v.vault,
    filters: ["period", "insurer", "account"],
    columns: [
      { key: "date", type: "date" },
      { key: "kind", type: "text", words: "cash.actions" },
      { key: "party", type: "text", format: listItem("cash.reasons") },
      { key: "account", type: "text", words: "finance.accounts" },
      { key: "amount", type: "money", total: true },
      { key: "reference", type: "code" },
      // Owner decision 03/12/2026: the month a payment covers and how many policy periods it names.
      { key: "month", type: "text" },
      { key: "periods", type: "number" },
      { key: "user", type: "text" },
      { key: "note", type: "text" },
    ],
    // A reverse movement is shown with a negative amount, so the total is what really went out.
    query: (q) => sql`
      SELECT ${DAY("x.d")} AS date, x.kind, x.party, x.account, x.amount, x.reference, x.month, x.periods, u.display_name AS "user", x.note
      FROM (
        SELECT ip.business_date AS d, 'insurer' AS kind, 'name:' || i.name AS party, ip.account_code AS account,
          CASE WHEN ip.reverses_id IS NULL THEN ip.amount_cents ELSE -ip.amount_cents END AS amount,
          ip.reference, ip.created_by, coalesce(ip.reason, ip.note) AS note, ip.insurer_id, ip.created_at,
          to_char(ip.covers_month, 'YYYY-MM') AS month,
          CASE WHEN ip.reverses_id IS NULL THEN (SELECT count(*) FROM insurer_payment_periods l WHERE l.insurer_payment_id = ip.id)::int END AS periods
        FROM insurer_payments ip JOIN insurers i ON i.id = ip.insurer_id
        UNION ALL
        SELECT w.business_date, 'withdrawal', coalesce('code:' || wr.code, 'name:' || wr.name), 'bank',
          CASE WHEN w.reverses_id IS NULL THEN w.amount_cents ELSE -w.amount_cents END,
          w.reference, w.created_by, coalesce(w.reason, w.explanation), NULL::uuid, w.created_at, NULL::text, NULL::int
        FROM bank_withdrawals w JOIN withdrawal_reasons wr ON wr.id = w.reason_id
      ) x LEFT JOIN users u ON u.id = x.created_by
      WHERE ${where([
        between(sql`x.d`, q),
        q.req.insurerId && sql`x.insurer_id = ${q.req.insurerId}`,
        q.req.account && sql`x.account = ${q.req.account}`,
      ])}
      ORDER BY x.d, x.created_at LIMIT ${q.limit}`,
  },
  {
    // Owner decision 03/12/2026: which policy periods a payment to the insurer covers, and which not
    // yet. Follow-up only: nothing here says what the agency owes the insurer.
    code: "insurer_remittance",
    allowed: (v) => v.can("reports.view") && v.vault,
    filters: ["period", "insurer", "status"],
    statuses: { prefix: "reports.remittanceStatus", values: ["covered", "uncovered"] },
    columns: [
      { key: "startDate", type: "date" },
      { key: "insurer", type: "text" },
      { key: "policyNumber", type: "code" },
      { key: "client", type: "text" },
      { key: "amount", type: "money", total: true },
      { key: "validity", type: "text", words: "policies.validities" },
      { key: "remittance", type: "text", words: "reports.remittanceStatus" },
      { key: "paidOn", type: "date" },
      { key: "month", type: "text" },
      { key: "reference", type: "code" },
    ],
    query: (q) => sql`
      SELECT ${DAY("pp.start_date")} AS "startDate", i.name AS insurer, p.policy_number AS "policyNumber", ${CLIENT} AS client,
        pp.total_amount_cents AS amount,
        CASE WHEN pp.validity_status <> 'active' THEN pp.validity_status WHEN pp.end_date < ${q.today}::date THEN 'expired' ELSE 'active' END AS validity,
        CASE WHEN pay.id IS NULL THEN 'uncovered' ELSE 'covered' END AS remittance,
        ${DAY("pay.business_date")} AS "paidOn", to_char(pay.covers_month, 'YYYY-MM') AS month, pay.reference
      FROM policy_periods pp
      JOIN policies p ON p.id = pp.policy_id
      JOIN clients c ON c.id = p.client_id
      JOIN insurers i ON i.id = p.insurer_id
      LEFT JOIN LATERAL (
        SELECT rip.id, rip.business_date, rip.covers_month, rip.reference
        FROM insurer_payment_periods rl JOIN insurer_payments rip ON rip.id = rl.insurer_payment_id
        WHERE rl.period_id = pp.id AND rip.reverses_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM insurer_payments rx WHERE rx.reverses_id = rip.id)
        LIMIT 1
      ) pay ON true
      WHERE ${where([
        between(sql`pp.start_date`, q),
        q.req.insurerId && sql`p.insurer_id = ${q.req.insurerId}`,
        q.req.status === "covered" && sql`pay.id IS NOT NULL`,
        q.req.status === "uncovered" && sql`pay.id IS NULL`,
      ])}
      ORDER BY pp.start_date, p.policy_number, pp.seq LIMIT ${q.limit}`,
  },
  {
    // ACAPS "Registre des actes de production" (owner decision 05/12/2026): one line per production act. A new issue is
    // an "affaire nouvelle", a renewal an "affaire renouvelee", every other change an "avenant". It shows the payments to
    // the insurer, so it needs the safe and bank. The commission is the premium times the type's rate, or left empty.
    code: "production_register",
    allowed: (v) => v.can("reports.view") && v.can("policies.view") && v.vault,
    filters: ["period", "insurer", "origin", "commission"],
    columns: [
      { key: "opDate", type: "date" },
      { key: "nature", type: "text", words: "reports.productionNature" },
      { key: "subscriber", type: "text" },
      { key: "insuranceCategory", type: "text" },
      { key: "policyNumber", type: "code" },
      { key: "effectiveDate", type: "date" },
      { key: "premium", type: "money", total: true },
      { key: "commission", type: "money", total: (req) => req.commission !== "empty" },
      { key: "collectedOn", type: "date" },
      // One payment may cover several policies: its whole amount is shown on each (no total).
      { key: "remitReference", type: "code" },
      { key: "remitAmount", type: "money" },
      { key: "remitDate", type: "date" },
    ],
    query: (q) => sql`
      SELECT ${DAY("x.op_date")} AS "opDate", x.nature, x.subscriber, x.category AS "insuranceCategory", x."policyNumber",
        ${DAY("x.effective")} AS "effectiveDate", x.premium,
        CASE WHEN ${q.req.commission !== "empty"} AND x.rate IS NOT NULL AND x.premium IS NOT NULL THEN round(x.premium * x.rate / 10000.0)::bigint END AS commission,
        ${DAY("x.collected")} AS "collectedOn", x.remit_reference AS "remitReference", x.remit_amount AS "remitAmount", ${DAY("x.remit_date")} AS "remitDate"
      FROM (
        SELECT o.op_date, o.created_at, o.is_historical, p.insurer_id,
          CASE o.operation_type WHEN 'new_issue' THEN 'new' WHEN 'renewal' THEN 'renewal' ELSE 'avenant' END AS nature,
          ${CLIENT} AS subscriber, t.name AS category, p.policy_number AS "policyNumber", t.commission_rate_bp AS rate,
          CASE WHEN o.operation_type IN ${PERIOD_OPS} THEN pp.start_date ELSE o.op_date END AS effective,
          CASE WHEN o.operation_type IN ${PERIOD_OPS} THEN pp.total_amount_cents ELSE o.price_difference_cents END AS premium,
          -- Collected: the day the last money came in, once nothing is left to pay; empty until then. An avenant is
          -- collected when it was paid at once (its fee and price difference); one added to the debts stays empty.
          CASE
            WHEN o.operation_type IN ${PERIOD_OPS} THEN CASE WHEN pp.collection_status = 'paid' THEN
              (SELECT max(${MONEY_IN}) FROM payments pm WHERE pm.period_id = pp.id AND pm.operation_id IS NULL AND pm.status IN ('collected', 'confirmed')) END
            ELSE (SELECT CASE WHEN o.net_cents > 0 AND sum(pm.amount_cents) >= o.net_cents THEN max(${MONEY_IN}) END
              FROM payments pm WHERE pm.operation_id = o.id AND pm.status IN ('collected', 'confirmed'))
          END AS collected,
          pay.reference AS remit_reference, pay.amount_cents AS remit_amount, pay.business_date AS remit_date
        FROM policy_operations o
        JOIN policies p ON p.id = o.policy_id
        JOIN policy_periods pp ON pp.id = o.period_id
        JOIN clients c ON c.id = p.client_id
        JOIN insurance_types t ON t.id = p.insurance_type_id
        -- The payment to the insurer that covers the period ("insurer_remittance"), for the acts that create one.
        LEFT JOIN LATERAL (
          SELECT rip.reference, rip.amount_cents, rip.business_date
          FROM insurer_payment_periods rl JOIN insurer_payments rip ON rip.id = rl.insurer_payment_id
          WHERE rl.period_id = pp.id AND rip.reverses_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM insurer_payments rx WHERE rx.reverses_id = rip.id)
          LIMIT 1
        ) pay ON o.operation_type IN ${PERIOD_OPS}
        WHERE o.operation_type IN ${PRODUCTION_OPS}
      ) x
      WHERE ${where([
        origin("x.is_historical", q),
        between(sql`x.op_date`, q),
        q.req.insurerId && sql`x.insurer_id = ${q.req.insurerId}`,
      ])}
      ORDER BY x.op_date, x.created_at LIMIT ${q.limit}`,
  },
  {
    code: "expenses",
    allowed: both("expenses.view"),
    filters: ["period", "status", "user", "origin"],
    statuses: { prefix: "cash.expenseStatus", values: ["pending", "approved", "rejected", "cancelled"] },
    columns: [
      { key: "date", type: "date" },
      { key: "category", type: "text", format: listItem("cash.categories") },
      { key: "amount", type: "money", total: true },
      { key: "account", type: "text", words: "finance.accounts" },
      { key: "status", type: "text", words: "cash.expenseStatus" },
      { key: "user", type: "text" },
      { key: "note", type: "text" },
    ],
    query: (q) => sql`
      SELECT ${DAY("e.expense_date")} AS date, coalesce('code:' || ec.code, 'name:' || ec.name) AS category, e.amount_cents AS amount,
        CASE WHEN ${q.seen.vault} OR e.account_code = 'drawer' THEN e.account_code END AS account, e.status, u.display_name AS "user", e.note
      FROM expenses e JOIN expense_categories ec ON ec.id = e.category_id LEFT JOIN users u ON u.id = e.created_by
      WHERE ${where([
        origin("e.is_historical", q),
        between(sql`e.expense_date`, q),
        q.req.status && sql`e.status = ${q.req.status}`,
        q.req.userId && sql`e.created_by = ${q.req.userId}`,
      ])}
      ORDER BY e.expense_date, e.created_at LIMIT ${q.limit}`,
  },
  {
    code: "closings",
    allowed: both("closing.view"),
    filters: ["period", "user"],
    columns: [
      { key: "date", type: "date" },
      { key: "openedAt", type: "datetime" },
      { key: "openedBy", type: "text" },
      { key: "closedAt", type: "datetime" },
      { key: "closedBy", type: "text" },
      { key: "opening", type: "money" },
      { key: "expected", type: "money" },
      { key: "counted", type: "money" },
      { key: "difference", type: "money", total: true },
      { key: "reason", type: "text" },
    ],
    query: (q) => sql`
      SELECT ${DAY("s.business_date")} AS date, ${AT("s.opened_at")} AS "openedAt", uo.display_name AS "openedBy",
        ${AT("s.closed_at")} AS "closedAt", uc.display_name AS "closedBy", s.opening_cents AS opening, s.expected_cents AS expected,
        s.counted_cents AS counted, s.difference_cents AS difference, s.close_reason AS reason
      FROM drawer_sessions s LEFT JOIN users uo ON uo.id = s.opened_by LEFT JOIN users uc ON uc.id = s.closed_by
      WHERE ${where([
        sql`s.status = 'closed'`,
        between(sql`s.business_date`, q),
        q.req.userId && sql`(s.opened_by = ${q.req.userId} OR s.closed_by = ${q.req.userId})`,
      ])}
      ORDER BY s.closed_at LIMIT ${q.limit}`,
  },
  {
    code: "collections",
    allowed: both("payments.view"),
    filters: ["period", "method", "status"],
    statuses: { prefix: "finance.paymentStatus", values: ["in_collection", "confirmed", "rejected"] },
    columns: [
      { key: "date", type: "date" },
      { key: "method", type: "text", words: "finance.methods" },
      { key: "number", type: "code" },
      { key: "bank", type: "text" },
      { key: "dueDate", type: "date" },
      { key: "client", type: "text" },
      { key: "policyNumber", type: "code" },
      { key: "amount", type: "money", total: true },
      { key: "status", type: "text", words: "finance.paymentStatus" },
    ],
    query: (q) => sql`
      SELECT ${DAY("pm.received_on")} AS date, pm.method, coalesce(cd.number, td.reference) AS number, coalesce(cd.bank, td.bank) AS bank,
        ${DAY("coalesce(cd.due_date, td.transfer_date)")} AS "dueDate", ${CLIENT} AS client, p.policy_number AS "policyNumber",
        pm.amount_cents AS amount, pm.status
      FROM payments pm JOIN policies p ON p.id = pm.policy_id JOIN clients c ON c.id = pm.client_id
      LEFT JOIN cheque_details cd ON cd.payment_id = pm.id LEFT JOIN transfer_details td ON td.payment_id = pm.id
      WHERE ${where([
        sql`pm.method <> 'cash'`,
        between(sql`pm.received_on`, q),
        q.req.method && sql`pm.method = ${q.req.method}`,
        q.req.status && sql`pm.status = ${q.req.status}`,
      ])}
      ORDER BY pm.received_on, pm.created_at LIMIT ${q.limit}`,
  },
  {
    code: "clients",
    allowed: both("clients.view"),
    filters: ["status"],
    statuses: { prefix: "reports.recordStatus", values: ["active", "archived"] },
    columns: [
      { key: "client", type: "text" },
      { key: "clientKind", type: "text", words: "clients.kinds" },
      { key: "idNumber", type: "code" },
      { key: "phone", type: "code" },
      { key: "vehicles", type: "number", total: true },
      { key: "activePolicies", type: "number", total: true },
      { key: "createdAt", type: "date" },
    ],
    query: (q) => sql`
      SELECT ${CLIENT} AS client, c.kind AS "clientKind", c.id_number AS "idNumber", c.phone,
        (SELECT count(*) FROM vehicles v WHERE v.client_id = c.id AND v.archived_at IS NULL)::int AS vehicles,
        (SELECT count(*) FROM policies p JOIN LATERAL (SELECT * FROM policy_periods x WHERE x.policy_id = p.id ORDER BY x.seq DESC LIMIT 1) lp ON true
          WHERE p.client_id = c.id AND lp.validity_status = 'active' AND lp.end_date >= ${q.today}::date
            AND NOT EXISTS (SELECT 1 FROM policies r WHERE r.replaces_policy_id = p.id))::int AS "activePolicies",
        ${DAY(`(c.created_at AT TIME ZONE 'Africa/Casablanca')`)} AS "createdAt"
      FROM clients c
      WHERE ${where([q.req.status === "active" && sql`c.archived_at IS NULL`, q.req.status === "archived" && sql`c.archived_at IS NOT NULL`])}
      ORDER BY client LIMIT ${q.limit}`,
  },
  {
    code: "vehicles",
    allowed: both("vehicles.view"),
    filters: ["status"],
    statuses: { prefix: "reports.recordStatus", values: ["active", "archived"] },
    columns: [
      { key: "plate", type: "code" },
      { key: "plateType", type: "text", words: "vehicles.plateTypes" },
      { key: "brand", type: "text" },
      { key: "fuel", type: "text", words: "vehicles.fuels" },
      { key: "fiscalPower", type: "number" },
      { key: "client", type: "text" },
      { key: "fleet", type: "text" },
    ],
    query: (q) => sql`
      SELECT v.plate, v.plate_type AS "plateType", v.brand, v.fuel, v.fiscal_power AS "fiscalPower", ${CLIENT} AS client,
        (SELECT f.name FROM fleet_vehicles fv JOIN fleets f ON f.id = fv.fleet_id WHERE fv.vehicle_id = v.id AND fv.removed_on IS NULL ORDER BY fv.created_at DESC LIMIT 1) AS fleet
      FROM vehicles v JOIN clients c ON c.id = v.client_id
      WHERE ${where([q.req.status === "active" && sql`v.archived_at IS NULL`, q.req.status === "archived" && sql`v.archived_at IS NOT NULL`])}
      ORDER BY client, v.plate LIMIT ${q.limit}`,
  },
  {
    code: "claims",
    allowed: both("claims.view"),
    filters: ["period", "insurer", "status", "origin"],
    statuses: { prefix: "followup.claimStatus", values: ["declared", "expertise", "processing", "closed", "rejected"] },
    columns: [
      { key: "declaredOn", type: "date" },
      { key: "accidentDate", type: "date" },
      { key: "claimNumber", type: "code" },
      { key: "client", type: "text" },
      { key: "policyNumber", type: "code" },
      { key: "insurer", type: "text" },
      { key: "status", type: "text", words: "followup.claimStatus" },
      { key: "requested", type: "money", total: true },
      { key: "compensated", type: "money", total: true },
    ],
    query: (q) => sql`
      SELECT ${DAY("cl.declared_on")} AS "declaredOn", ${DAY("cl.accident_date")} AS "accidentDate", cl.claim_number AS "claimNumber",
        ${CLIENT} AS client, p.policy_number AS "policyNumber", i.name AS insurer, cl.status,
        cl.requested_cents AS requested, cl.compensated_cents AS compensated
      FROM claims cl JOIN clients c ON c.id = cl.client_id JOIN policies p ON p.id = cl.policy_id JOIN insurers i ON i.id = cl.insurer_id
      WHERE ${where([
        origin("cl.is_historical", q),
        between(sql`cl.declared_on`, q),
        q.req.insurerId && sql`cl.insurer_id = ${q.req.insurerId}`,
        q.req.status && sql`cl.status = ${q.req.status}`,
      ])}
      ORDER BY cl.declared_on, cl.created_at LIMIT ${q.limit}`,
  },
  {
    // ACAPS "Registre des sinistres, reglements et recours" (annex 3, owner decision 05/12/2026): one line per claim,
    // dated by its settlement once settled, by its declaration until then. The settled amount is the compensated one.
    code: "claims_register",
    allowed: both("claims.view"),
    filters: ["period", "insurer", "origin"],
    columns: [
      { key: "opDate", type: "date" },
      { key: "accidentDate", type: "date" },
      { key: "declarationReceived", type: "date" },
      { key: "policyNumber", type: "code" },
      { key: "insured", type: "text" },
      { key: "insuranceCategory", type: "text" },
      { key: "insurerReference", type: "code" },
      { key: "beneficiary", type: "text" },
      { key: "settlementReference", type: "code" },
      { key: "settlementAmount", type: "money", total: true },
      { key: "settlementDate", type: "date" },
      { key: "recourse", type: "money", total: true },
      { key: "remarks", type: "text" },
    ],
    query: (q) => sql`
      SELECT ${DAY("coalesce(cl.settlement_date, cl.declared_on)")} AS "opDate", ${DAY("cl.accident_date")} AS "accidentDate",
        ${DAY("cl.declared_on")} AS "declarationReceived", p.policy_number AS "policyNumber", ${CLIENT} AS insured, t.name AS "insuranceCategory",
        cl.claim_number AS "insurerReference", nullif(cl.beneficiary, '') AS beneficiary, nullif(cl.settlement_reference, '') AS "settlementReference",
        cl.compensated_cents AS "settlementAmount", ${DAY("cl.settlement_date")} AS "settlementDate", cl.recourse_cents AS recourse,
        nullif(cl.notes, '') AS remarks
      FROM claims cl JOIN clients c ON c.id = cl.client_id JOIN policies p ON p.id = cl.policy_id JOIN insurance_types t ON t.id = p.insurance_type_id
      WHERE ${where([
        origin("cl.is_historical", q),
        between(sql`cl.declared_on`, q),
        q.req.insurerId && sql`cl.insurer_id = ${q.req.insurerId}`,
      ])}
      ORDER BY cl.declared_on, cl.created_at LIMIT ${q.limit}`,
  },
  {
    code: "cancellations",
    allowed: both("policies.view"),
    filters: ["period", "insurer", "status", "user", "origin"],
    statuses: { prefix: "reports.cancelKinds", values: ["annulment", "cancellation"] },
    columns: [
      { key: "date", type: "date" },
      { key: "kind", type: "text", words: "reports.cancelKinds" },
      { key: "policyNumber", type: "code" },
      { key: "client", type: "text" },
      { key: "insurer", type: "text" },
      { key: "reason", type: "text" },
      { key: "net", type: "money", total: true },
      { key: "user", type: "text" },
    ],
    query: (q) => sql`
      SELECT ${DAY("o.op_date")} AS date, o.operation_type AS kind, p.policy_number AS "policyNumber", ${CLIENT} AS client, i.name AS insurer,
        o.reason, o.net_cents AS net, u.display_name AS "user"
      FROM policy_operations o JOIN policies p ON p.id = o.policy_id JOIN clients c ON c.id = p.client_id JOIN insurers i ON i.id = p.insurer_id
      LEFT JOIN users u ON u.id = o.performed_by
      WHERE ${where([
        origin("o.is_historical", q),
        sql`o.operation_type IN ('annulment', 'cancellation')`,
        between(sql`o.op_date`, q),
        q.req.insurerId && sql`p.insurer_id = ${q.req.insurerId}`,
        q.req.status && sql`o.operation_type = ${q.req.status}`,
        q.req.userId && sql`o.performed_by = ${q.req.userId}`,
      ])}
      ORDER BY o.op_date, o.created_at LIMIT ${q.limit}`,
  },
  {
    code: "user_activity",
    allowed: (v) => v.manager,
    filters: ["period", "user"],
    columns: [
      { key: "user", type: "text" },
      { key: "logins", type: "number", total: true },
      { key: "actions", type: "number", total: true },
      { key: "policies", type: "number", total: true },
      { key: "paymentsCount", type: "number", total: true },
      { key: "paymentsAmount", type: "money", total: true },
      { key: "lastAt", type: "datetime" },
    ],
    query: (q) => sql`
      SELECT u.display_name AS "user",
        (SELECT count(*) FROM audit_log a WHERE a.user_id = u.id AND a.action = 'auth.login' AND ${between(LOCAL_DAY("a.at"), q)})::int AS logins,
        (SELECT count(*) FROM audit_log a WHERE a.user_id = u.id AND a.action NOT LIKE 'auth.%' AND ${between(LOCAL_DAY("a.at"), q)})::int AS actions,
        (SELECT count(*) FROM policy_periods pp WHERE pp.created_by = u.id AND ${between(LOCAL_DAY("pp.created_at"), q)})::int AS policies,
        (SELECT count(*) FROM payments pm WHERE pm.received_by = u.id AND ${between(sql`pm.received_on`, q)})::int AS "paymentsCount",
        coalesce((SELECT sum(pm.amount_cents) FROM payments pm WHERE pm.received_by = u.id AND pm.status NOT IN ('rejected', 'cancelled') AND ${between(sql`pm.received_on`, q)}), 0) AS "paymentsAmount",
        (SELECT ${AT("max(a.at)")} FROM audit_log a WHERE a.user_id = u.id AND ${between(LOCAL_DAY("a.at"), q)}) AS "lastAt"
      FROM users u
      WHERE ${where([q.req.userId && sql`u.id = ${q.req.userId}`])}
      ORDER BY u.role, u.display_name LIMIT ${q.limit}`,
  },
  {
    code: "audit",
    allowed: (v) => v.manager,
    filters: ["period", "user"],
    columns: [
      { key: "time", type: "datetime" },
      { key: "user", type: "text" },
      { key: "action", type: "text", words: "audit.actions" },
      { key: "entity", type: "code" },
      { key: "reason", type: "text" },
      { key: "device", type: "code" },
    ],
    query: (q) => sql`
      SELECT ${AT("a.at")} AS time, u.display_name AS "user", replace(a.action, '.', '_') AS action, a.entity_type AS entity, a.reason, a.device
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE ${where([between(LOCAL_DAY("a.at"), q), q.req.userId && sql`a.user_id = ${q.req.userId}`])}
      ORDER BY a.id LIMIT ${q.limit}`,
  },
  {
    code: "messages",
    allowed: (v) => v.manager,
    filters: ["period", "user", "status"],
    statuses: { prefix: "editRequests.statuses", values: ["pending", "approved", "rejected", "used", "expired"] },
    // Titles, sender, recipients and dates only: the text of the messages stays in the messages screen.
    columns: [
      { key: "time", type: "datetime" },
      { key: "kind", type: "text", words: "reports.messageKinds" },
      {
        key: "subject",
        type: "text",
        format: (v, lang) => {
          const request = /^edit_request:([a-z_]+):/.exec(v);
          if (request) return tr(lang, "editRequests.threadSubject", { entity: word(lang, "editRequests.entities", request[1]) });
          const event = /^system:([a-z_]+)$/.exec(v);
          if (event) return tr(lang, `messages.events.${event[1]}.subject`, {}, tr(lang, "messages.system"));
          return v;
        },
      },
      { key: "from", type: "text" },
      { key: "recipients", type: "text" },
      { key: "messagesCount", type: "number", total: true },
      { key: "status", type: "text", words: "editRequests.statuses" },
    ],
    query: (q) => sql`
      SELECT ${AT("x.at")} AS time, x.kind, x.subject, u.display_name AS "from", x.recipients, x."messagesCount", x.status
      FROM (
        SELECT t.created_at AS at, CASE WHEN t.edit_request_id IS NOT NULL THEN 'edit_request' WHEN t.kind = 'system' THEN 'system' ELSE 'message' END AS kind,
          t.subject, t.created_by AS who,
          (SELECT string_agg(DISTINCT ru.display_name, ', ') FROM messages m JOIN message_recipients mr ON mr.message_id = m.id JOIN users ru ON ru.id = mr.user_id WHERE m.thread_id = t.id) AS recipients,
          (SELECT count(*) FROM messages m WHERE m.thread_id = t.id)::int AS "messagesCount",
          er.status
        FROM message_threads t LEFT JOIN edit_requests er ON er.id = t.edit_request_id
      ) x LEFT JOIN users u ON u.id = x.who
      WHERE ${where([
        between(LOCAL_DAY("x.at"), q),
        q.req.userId && sql`x.who = ${q.req.userId}`,
        q.req.status && sql`x.status = ${q.req.status}`,
      ])}
      ORDER BY x.at LIMIT ${q.limit}`,
  },
];
