/**
 * Where the server keeps the code that locks the backups: a file in the protected "secrets" folder
 * (Windows administrators and the server only), next to the other secrets. Never in the database (it
 * would be inside the backups), never in a log. A file of its own, replaced in one step: a power cut
 * must not damage the passwords of the database.
 */
import { randomInt } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { makeBackupCode, normalizeBackupCode } from "@alyassir/domain";

export interface StoredCode {
  code: string;
  createdAt: string;
  /** Since when it locks the backups; null until the manager has typed its last digits. */
  activeSince: string | null;
}

export function newBackupCode(): string {
  return makeBackupCode(Array.from({ length: 28 }, () => randomInt(10)));
}

/**
 * null: no code, or a damaged file (the same for the manager: he types it again from his page). Any other
 * reading error is thrown: a backup must fail and be tried again, never leave the server unlocked.
 */
export function readBackupCode(file: string): StoredCode | null {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  let s: Partial<StoredCode>;
  try {
    s = JSON.parse(text) as Partial<StoredCode>;
  } catch {
    return null;
  }
  if (typeof s.code !== "string" || normalizeBackupCode(s.code) !== s.code) return null;
  return { code: s.code, createdAt: String(s.createdAt ?? ""), activeSince: s.activeSince ?? null };
}

export function writeBackupCode(file: string, stored: StoredCode): void {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.new`;
  const fd = openSync(next, "w", 0o600);
  try {
    writeSync(fd, JSON.stringify(stored, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(next, file);
}
