import { sql, type SQL } from "drizzle-orm";
import { normalizeDocumentNumber, normalizeIdNumber, normalizePhone, normalizePlate } from "@alyassir/shared";

/**
 * What a person types in a search box finds the same policies and clients in every list (SPEC 9.1;
 * owner decision 04/12/2026: search in the debts, the payments and the account movements too).
 */

/** LIKE pattern for a piece of text typed by a person (wildcards are taken literally). */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Ids of the clients whose name or company name contains the text, or whose identity or phone is it. */
export function clientIdsMatching(text: string): SQL {
  const parts: SQL[] = [sql`full_name ILIKE ${likePattern(text)}`, sql`company_name ILIKE ${likePattern(text)}`];
  const id = normalizeIdNumber(text);
  if (id) parts.push(sql`id_normalized = ${id}`);
  const phone = normalizePhone(text);
  if (phone) parts.push(sql`phone = ${phone}`);
  return sql`(SELECT id FROM clients WHERE ${sql.join(parts, sql` OR `)})`;
}

/** Ids of the policies whose number, one of whose certificates or one of whose vehicles' plates contains the text. */
export function policyIdsMatching(text: string): SQL {
  const doc = normalizeDocumentNumber(text);
  const plate = normalizePlate(text);
  const parts: SQL[] = [];
  if (doc) {
    parts.push(sql`SELECT id FROM policies WHERE number_normalized LIKE ${likePattern(doc)}`);
    parts.push(sql`SELECT policy_id FROM certificates WHERE number_normalized LIKE ${likePattern(doc)}`);
  }
  if (plate) {
    parts.push(sql`SELECT pp.policy_id FROM policy_periods pp JOIN period_vehicles pv ON pv.period_id = pp.id
      JOIN vehicles v ON v.id = pv.vehicle_id WHERE v.plate_normalized LIKE ${likePattern(plate)}`);
  }
  if (!parts.length) return sql`(SELECT NULL::uuid WHERE false)`;
  return sql`(${sql.join(parts, sql` UNION `)})`;
}
