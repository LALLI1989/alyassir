/**
 * Interface rules checked on every build (SPEC 3.1, 23, 29):
 *  - no fixed text inside components: everything goes through the translation files;
 *  - every translation key used exists in Arabic (and so in French, see packages/i18n);
 *  - only logical direction classes (ms-/me-/start/end), never left/right.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ar } from "@alyassir/i18n";
import { APP_VERSION } from "@alyassir/shared";
import { businessDayBound, dayOf, formatDateTime, formatMonth, previousMonth } from "./lib/format";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(name) && !name.endsWith(".test.ts") ? [p] : [];
  });
}

const SOURCES = [...files(join(__dirname)), ...files(join(__dirname, "..", "..", "..", "packages", "ui", "src"))];

function has(obj: unknown, path: string): boolean {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (typeof cur !== "object" || cur === null || !(part in cur)) return false;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === "string";
}

describe("interface quality", () => {
  it("no fixed text between JSX tags", () => {
    const offenders: string[] = [];
    for (const file of SOURCES.filter((f) => f.endsWith(".tsx"))) {
      const src = readFileSync(file, "utf8");
      // Text directly between > and < containing letters (Latin or Arabic), not inside {...}.
      for (const m of src.matchAll(/(.)>([^<>{}\n]*[A-Za-z\u0600-\u06FF]{2,}[^<>{}\n]*)<(\/?)/g)) {
        const before = m[1] ?? "";
        const raw = m[2] ?? "";
        const closing = m[3] === "/";
        // TypeScript, not JSX: "=> api<T>(...)" (arrow) or "Promise<T>" (a generic right after a name).
        if (before === "=" || (/\w$/.test(raw) && !closing)) continue;
        const text = raw.trim();
        offenders.push(`${file}: "${text}"`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("every translation key used exists in the Arabic file", () => {
    const missing: string[] = [];
    for (const file of SOURCES) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/\bt\("([a-zA-Z0-9_.]+)"/g)) {
        if (m[1] && !has(ar, m[1])) missing.push(`${file}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("only logical direction classes (works in Arabic and French)", () => {
    const physical = /(?<![\w-])(?:-?(?:ml|mr|pl|pr|left|right|border-l|border-r|rounded-l|rounded-r|rounded-tl|rounded-tr|rounded-bl|rounded-br)-[\w./[\]]+|text-left|text-right|float-left|float-right)(?![\w-])/g;
    const offenders: string[] = [];
    for (const file of SOURCES) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/className=(?:"([^"]*)"|\{cn\(([^)]*)\)\}|\{`([^`]*)`\})/g)) {
        const classes = m[1] ?? m[2] ?? m[3] ?? "";
        const hits = classes.match(physical);
        if (hits) offenders.push(`${file}: ${hits.join(" ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("version", () => {
  const ROOT = join(__dirname, "..", "..", "..");
  const text = (...path: string[]) => readFileSync(join(ROOT, ...path), "utf8");

  it("the server, the desktop app and the installer carry one and the same version", () => {
    const found: Record<string, string | undefined> = {};
    const packages = [
      ...readdirSync(join(ROOT, "packages")).map((p) => ["packages", p, "package.json"]),
      ["apps", "server", "package.json"],
      ["apps", "desktop", "package.json"],
      ["apps", "desktop", "src-tauri", "tauri.conf.json"],
    ];
    for (const p of packages) found[p.join("/")] = (JSON.parse(text(...p)) as { version?: string }).version;
    for (const p of [["Cargo.toml"], ["crates", "server-link", "Cargo.toml"]]) {
      found[p.join("/")] = /^version = "([^"]+)"/m.exec(text("apps", "desktop", "src-tauri", ...p))?.[1];
    }
    for (const [file, version] of Object.entries(found)) expect(version, file).toBe(APP_VERSION);
  });
});

describe("dates", () => {
  it("are shown DD/MM/YYYY in Casablanca time", () => {
    expect(formatDateTime("2026-10-27T09:05:00Z")).toMatch(/^27\/10\/2026 \d{2}:05$/);
  });

  it("a business day starts at midnight Casablanca, whatever the season", () => {
    for (const day of ["2026-01-15", "2026-03-01", "2026-07-15", "2026-10-27"]) {
      const start = businessDayBound(day, false);
      const end = businessDayBound(day, true);
      expect(start).toBeDefined();
      expect(formatDateTime(start)).toBe(`${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)} 00:00`);
      expect(formatDateTime(end)).toBe(`${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)} 23:59`);
    }
    expect(businessDayBound("27/10/2026", false)).toBeUndefined();
  });

  it("the month settled with an insurer defaults to the one before, in Casablanca time", () => {
    expect(previousMonth(new Date("2026-12-03T10:00:00Z"))).toBe("2026-11");
    expect(previousMonth(new Date("2026-01-10T10:00:00Z"))).toBe("2025-12");
    expect(previousMonth(new Date("2026-11-01T12:00:00Z"))).toBe("2026-10");
    expect(formatMonth("2026-11")).toBe("11/2026");
    expect(formatMonth(null)).toBe("");
  });

  it("an instant belongs to its business day in Casablanca (the day a payment was confirmed)", () => {
    for (const day of ["2026-01-15", "2026-07-15", "2026-10-27"]) {
      expect(dayOf(businessDayBound(day, false) as string)).toBe(day);
      expect(dayOf(businessDayBound(day, true) as string)).toBe(day);
    }
  });
});
