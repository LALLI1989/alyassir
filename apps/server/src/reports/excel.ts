/**
 * A report as an Excel file (ExcelJS, SPEC 3 and 19): the agency's header (10/12/2026), title, filters,
 * translated headers, rows and totals. Arabic sheets read from right to left. Amounts are written in
 * dirhams with 2 decimals (cents / 100 is exact for display) and stay numbers, so the owner can add
 * them up in Excel.
 */
import ExcelJS from "exceljs";
import type { ReportDto } from "@alyassir/shared";
import { tr, type Lang } from "./texts";

/** The agency's header: its lines already written out, and its logo if it has one. */
export interface ExcelAgency {
  lines: string[];
  logo: { data: Buffer; type: "image/png" | "image/jpeg" } | null;
}

/** Name in the chosen language, address, phone and e-mail, licence and ICE; empty values left out. */
export function agencyLines(
  a: { nameAr: string; nameFr: string; address: string; phone: string; email: string; licenseNumber: string; ice: string },
  lang: Lang,
): string[] {
  const join = (...parts: string[]) => parts.filter(Boolean).join(" · ");
  return [
    lang === "fr" ? a.nameFr : a.nameAr,
    a.address,
    join(a.phone, a.email),
    join(a.licenseNumber && tr(lang, "receipt.license", { number: a.licenseNumber }), a.ice && tr(lang, "receipt.ice", { number: a.ice })),
  ].filter(Boolean);
}

/** Width and height of a PNG or JPEG, read from its first bytes (null when not found). */
export function imageSize(data: Buffer): { width: number; height: number } | null {
  if (data.length >= 24 && data[0] === 0x89 && data[1] === 0x50) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  let i = 2;
  while (data[0] === 0xff && data[1] === 0xd8 && i + 9 < data.length && data[i] === 0xff) {
    const marker = data[i + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: data.readUInt16BE(i + 7), height: data.readUInt16BE(i + 5) };
    }
    i += 2 + data.readUInt16BE(i + 2);
  }
  return null;
}

/** The logo fits a box of 140 x 60 pixels, its proportions kept. */
function logoBox(data: Buffer): { width: number; height: number } {
  const size = imageSize(data);
  if (!size || size.width <= 0 || size.height <= 0) return { width: 120, height: 60 };
  const scale = Math.min(140 / size.width, 60 / size.height);
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}

export async function toExcel(report: ReportDto, lang: Lang, agency: ExcelAgency | null = null): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = "Alyassir";
  book.created = new Date(report.generatedAt);
  const sheet = book.addWorksheet(report.code);
  const width = Math.max(1, report.columns.length);
  // The logo takes the last two columns of the header; the text the others.
  const logo = agency?.logo ?? null;
  const textWidth = logo && width > 2 ? width - 2 : width;
  const line = (values: (string | number | null)[], merge = textWidth) => {
    const row = sheet.addRow(values);
    if (merge > 1) sheet.mergeCells(row.number, 1, row.number, merge);
    return row;
  };

  if (agency && agency.lines.length > 0) {
    agency.lines.forEach((text, i) => {
      const row = line([text]);
      if (i === 0) row.font = { bold: true, size: 13 };
    });
    if (logo) {
      const id = book.addImage({ base64: logo.data.toString("base64"), extension: logo.type === "image/png" ? "png" : "jpeg" });
      sheet.addImage(id, { tl: { col: textWidth, row: 0 }, ext: logoBox(logo.data), editAs: "oneCell" });
    }
    sheet.addRow([]);
  }
  line([report.title], width).font = { bold: true, size: 14 };
  line([report.subtitle], width);
  if (report.summary) line([report.summary], width).font = { bold: true };
  sheet.addRow([]);
  const header = sheet.addRow(report.columns.map((c) => c.label));
  header.font = { bold: true };
  header.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE5E7EB" } };
    cell.border = { bottom: { style: "thin" } };
  });
  sheet.views = [{ rightToLeft: lang === "ar", state: "frozen", ySplit: header.number }];

  const cell = (type: string, v: string | number | null) => {
    if (v === null) return null;
    if (type === "money" && typeof v === "number") return v / 100;
    return v;
  };
  for (const r of report.rows) sheet.addRow(report.columns.map((c) => cell(c.type, r[c.key] ?? null)));

  if (Object.keys(report.totals).length > 0) {
    const values = report.columns.map((c, i) => (c.key in report.totals ? cell(c.type, report.totals[c.key] ?? 0) : i === 0 ? tr(lang, "reports.total") : null));
    const totalRow = sheet.addRow(values);
    totalRow.font = { bold: true };
    totalRow.eachCell((c) => (c.border = { top: { style: "thin" } }));
  }
  if (report.truncated) sheet.addRow([tr(lang, "reports.truncated", { max: report.rows.length, count: report.rowCount })]);

  report.columns.forEach((c, i) => {
    const col = sheet.getColumn(i + 1);
    if (c.type === "money") col.numFmt = "#,##0.00";
    const longest = Math.max(c.label.length, ...report.rows.slice(0, 500).map((r) => String(r[c.key] ?? "").length));
    col.width = Math.min(45, Math.max(10, longest + 2));
  });
  return Buffer.from(await book.xlsx.writeBuffer());
}
