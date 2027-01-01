/**
 * Backup files on disk. The Google Drive folder holds the hourly, daily and manual backups:
 *   hourly/2026-10-29/alyassir-hourly-2026-10-29-1000.dump
 *   2026-10/alyassir-daily-2026-10-29.dump          (one folder per month, SPEC 20)
 *   manual/alyassir-manual-2026-10-29-103512.dump
 * Locked with the code (29/12/2026), their names end in ".dump.enc".
 * The server's own folder holds pre-update-*.dump (installer) and safety/ copies taken before a restore:
 * these never leave the server and stay readable without the code.
 * The screen never sends a path: it sends an id from the list, checked against the list again.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { isExpired, isLockedName, parseBackupFileName } from "@alyassir/domain";
import type { BackupFileDto, BackupKindCode } from "@alyassir/shared";
import { sha256File } from "./pg";

export interface BackupFile extends BackupFileDto {
  path: string;
  day: string;
}

const PRE_UPDATE = /^pre-update-(\d{4})(\d{2})(\d{2})-\d{6}\.dump$/;

export function folderFor(root: string, kind: "hourly" | "daily" | "manual" | "safety", day: string): string {
  if (kind === "hourly") return join(root, "hourly", day);
  if (kind === "daily") return join(root, day.slice(0, 7));
  return join(root, kind);
}

function walk(dir: string, depth: number, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory() && depth > 0) walk(p, depth - 1, out);
    else if (e.isFile() && (e.name.endsWith(".dump") || isLockedName(e.name))) out.push(p);
  }
}

const idOf = (place: string, root: string, path: string) => Buffer.from(`${place}|${relative(root, path)}`).toString("base64url");

function checked(path: string): boolean | null {
  const fp = `${path}.sha256`;
  return existsSync(fp) ? true : null;
}

/** Every backup file of both folders, newest first. `checked` is only "has a fingerprint" here; verify() reads it. */
export function listBackups(driveDir: string, internalDir: string): BackupFile[] {
  const files: BackupFile[] = [];
  const add = (place: "drive" | "internal", root: string, path: string) => {
    const name = path.split(sep).pop() ?? "";
    const parsed = parseBackupFileName(name);
    const pre = PRE_UPDATE.exec(name);
    const kind: BackupKindCode | null = parsed ? parsed.kind : pre ? "pre_update" : null;
    if (!kind) return;
    const st = statSync(path);
    files.push({
      id: idOf(place, root, path),
      name,
      kind,
      place,
      at: st.mtime.toISOString(),
      sizeBytes: st.size,
      checked: checked(path),
      locked: isLockedName(name),
      path,
      day: parsed ? parsed.day : pre ? `${pre[1]}-${pre[2]}-${pre[3]}` : "",
    });
  };
  const drive: string[] = [];
  if (driveDir) walk(driveDir, 2, drive);
  for (const p of drive) add("drive", driveDir, p);
  const internal: string[] = [];
  walk(internalDir, 1, internal);
  for (const p of internal) add("internal", internalDir, p);
  return files.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** True when the fingerprint file matches the content; null when there is none. */
export async function verifyBackup(path: string): Promise<boolean | null> {
  const fp = `${path}.sha256`;
  if (!existsSync(fp)) return null;
  const expected = readFileSync(fp, "utf8").trim().split(/\s+/)[0]?.toLowerCase();
  return expected === (await sha256File(path));
}

export function removeBackup(path: string): void {
  rmSync(path, { force: true });
  rmSync(`${path}.sha256`, { force: true });
}

/** Whatever the date says, the newest backups always stay (owner decision 28/12/2026). */
export const ALWAYS_KEEP = { hourly: 24, daily: 7 } as const;

/** Removes what is past its keeping time (hourly 30 days; daily, manual, safety 6 months). Returns the names removed. */
export function cleanOld(files: BackupFile[], today: string): string[] {
  const removed: string[] = [];
  const keep = new Set<string>();
  for (const kind of ["hourly", "daily"] as const) {
    // Names hold the day and hour, so they sort by date.
    const newest = files.filter((f) => f.kind === kind).sort((a, b) => (a.name < b.name ? 1 : -1));
    for (const f of newest.slice(0, ALWAYS_KEEP[kind])) keep.add(f.path);
  }
  for (const f of files) {
    if (f.kind === "pre_update" || f.kind === "usb") continue;
    if (!keep.has(f.path) && isExpired(f.kind, f.day, today)) {
      removeBackup(f.path);
      removed.push(f.name);
    }
  }
  return removed;
}

/** The backups taken before the last updates that stay on the server (owner decision 01/01/2027). */
export const PRE_UPDATE_KEEP = 5;

/**
 * After a successful update: only the newest backups taken before an update stay, and always `current`, the
 * one of this update (the clock may have been wrong before). Returns the names removed.
 */
export function prunePreUpdate(internalDir: string, current: string | null): string[] {
  const names = readdirSync(internalDir).filter((n) => PRE_UPDATE.test(n)).sort().reverse();
  const old = names.filter((n) => !current || n !== basename(current));
  const removed = old.slice(current ? PRE_UPDATE_KEEP - 1 : PRE_UPDATE_KEEP);
  for (const n of removed) removeBackup(join(internalDir, n));
  return removed;
}

/** Can the server write in this folder? Creates it when its parent exists. */
export function folderProblem(dir: string): "missing" | "not_writable" | null {
  if (!dir) return "missing";
  const abs = resolve(dir);
  try {
    if (!existsSync(abs)) mkdirSync(abs, { recursive: false });
  } catch {
    return "missing";
  }
  try {
    if (!statSync(abs).isDirectory()) return "missing";
    const probe = join(abs, `.alyassir-write-test-${process.pid}`);
    writeFileSync(probe, "ok");
    rmSync(probe, { force: true });
    return null;
  } catch {
    return "not_writable";
  }
}

