/**
 * Backups and restore (Phase 6B, SPEC 20, 20.1, owner decisions 29/10/2026 and 29/12/2026). The server
 * takes the backups; only the manager sees, restores or deletes them. One code locks all of them. The
 * USB key that stays plugged in is copied to by itself; without it the monthly USB copy may block the
 * application until it is done or skipped with a reason.
 */
import { z } from "zod";
import { isIsoDate } from "./insurance";

export const BACKUP_KINDS = ["hourly", "daily", "manual", "safety", "usb", "pre_update"] as const;
export type BackupKindCode = (typeof BACKUP_KINDS)[number];

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time_format");

export const backupSettingsSchema = z
  .object({
    workDays: z.array(z.number().int().min(1).max(7)).min(1, "work_days_required").max(7),
    workStart: time,
    workEnd: time,
    usbTime: time,
    /** Space of the agency's Google account, in GB. */
    driveQuotaGb: z.number().int("invalid").min(1, "invalid").max(100_000, "invalid"),
  })
  .superRefine((v, ctx) => {
    if (v.workStart >= v.workEnd) ctx.addIssue({ code: "custom", message: "end_before_start", path: ["workEnd"] });
    if (new Set(v.workDays).size !== v.workDays.length) ctx.addIssue({ code: "custom", message: "invalid", path: ["workDays"] });
  });
export type BackupSettings = z.infer<typeof backupSettingsSchema>;

export const backupDirSchema = z.object({ path: z.string().trim().min(3, "required").max(260) });
/** The manager types his password again before a restore (explicit confirmation, SPEC 20). */
export const restoreSchema = z.object({ password: z.string().min(1, "required").max(200) });
/** The manager types his password again to say that the server's clock is right (28/12/2026). */
export const confirmClockSchema = z.object({ password: z.string().min(1, "required").max(200) });
export const usbSkipSchema = z.object({ reason: z.string().trim().min(3, "reason_required").max(500) });
/** The day of the newest backup the manager sees at drive.google.com; null: he finds none. */
export const driveSeenSchema = z.object({ day: z.string().refine(isIsoDate, "date_format").nullable() });
/** Shows the code that locks the backups (made at the first call): the manager's password every time. */
export const backupCodeSchema = z.object({ password: z.string().min(1, "required").max(200) });
/** The last 5 digits typed from the printed page: the manager has it, the backups may be locked. */
export const backupCodeConfirmSchema = z.object({ last: z.string().trim().regex(/^\d{5}$/, "invalid") });
/** The code of an earlier page, for a server that does not have it. */
export const backupCodeUseSchema = z.object({ password: z.string().min(1, "required").max(200), code: z.string().min(1, "required").max(100) });
export const usbCopySchema = z.object({ drive: z.string().regex(/^[A-Z]:$|^test$/, "invalid") });

export interface BackupFileDto {
  /** Opaque id given by the server (never a path chosen by the screen). */
  id: string;
  name: string;
  kind: BackupKindCode;
  /** "drive": the folder uploaded by Google Drive; "internal": the server's own folder (before updates, safety copies). */
  place: "drive" | "internal";
  at: string;
  sizeBytes: number;
  /** The SHA-256 written next to the file matches its content (null: no fingerprint file). */
  checked: boolean | null;
  /** Locked with the code. */
  locked: boolean;
}

/**
 * The code that locks the backups. "pending": made, but the manager has not typed its last digits yet
 * (nothing is locked). "lost": the backups were locked but this server does not have the code any more.
 */
export type BackupCodeState = "none" | "pending" | "active" | "lost";

export interface BackupCodeStateDto {
  state: BackupCodeState;
  since: string | null;
  /** Backups of the Google Drive folder still readable without the code (the server locks them one by one). */
  unlocked: number;
}

/** For the printed page. */
export interface BackupCodeDto {
  /** "12345-67890-..." */
  code: string;
  active: boolean;
}

export interface BackupSpaceDto {
  /** Backups in the folder sent to Google, and the space of the Google account. */
  usedBytes: number;
  quotaBytes: number;
  /** Free space on the server's disk (null: unknown). */
  freeBytes: number | null;
  driveLow: boolean;
  diskLow: boolean;
}

/** The last weekly test: the newest backup really restored in a separate database. */
export interface RestoreTestDto {
  at: string;
  ok: boolean;
  file: string | null;
  error: string | null;
}

export interface BackupsDto {
  /** False when this server cannot take backups (demo, tests). */
  enabled: boolean;
  dir: string;
  /** Why the folder cannot be used, or null. */
  dirProblem: "missing" | "not_writable" | null;
  lastOkAt: string | null;
  lastError: string | null;
  running: boolean;
  settings: BackupSettings;
  files: BackupFileDto[];
  /** Google Drive on the server computer (Phase 8A). */
  drive: DriveStateDto;
  code: BackupCodeStateDto;
  space: BackupSpaceDto | null;
  restoreTest: RestoreTestDto | null;
}

export interface UsbStateDto {
  state: "none" | "remind" | "block";
  month: string | null;
  dueOn: string | null;
  blockFrom: string | null;
  /** The request comes from the server computer: only there can the key be used. */
  atServer: boolean;
  drives: { drive: string; label: string; freeBytes: number }[];
  canSkip: boolean;
  lastDone: { at: string; by: string | null } | null;
  /** The key that stays plugged in: the server copies to it by itself every day. */
  auto: { label: string; lastAt: string | null } | null;
  /** The manager chooses that key. */
  canChoose: boolean;
}

/**
 * Google Drive watch (Phase 8A): is the Drive app running on the server computer (null: not checked
 * yet, or not Windows), and is the weekly "check your backups in drive.google.com" still to confirm.
 */
export interface DriveStateDto {
  running: boolean | null;
  checkedAt: string | null;
  confirmDue: boolean;
  confirmedAt: string | null;
  /** What the manager saw the last time (29/12/2026): the day typed, and whether it was recent. */
  seenAt: string | null;
  seenDay: string | null;
  seenOk: boolean | null;
  /** Two weeks without a good look: red bar for the manager. */
  late: boolean;
}

/** For the manager's dashboard card and red bar. */
export interface BackupStatusDto {
  enabled: boolean;
  /** Google Drive on the server computer (Phase 8A). */
  drive: DriveStateDto;
  lastOkAt: string | null;
  /** More than two working hours without a good backup, or the folder cannot be used. */
  late: boolean;
  dirProblem: BackupsDto["dirProblem"];
  code: BackupCodeState;
  space: BackupSpaceDto | null;
  restoreTest: RestoreTestDto | null;
}
