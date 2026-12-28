/**
 * An update in progress, written on disk (owner decision 28/12/2026) so that a failed or cut update
 * (power cut, setup closed) can always go back to the program that worked.
 *
 * The installer creates update-pending.json in the program folder just before it puts the old program
 * aside (server.prev, pgsql.prev, service.prev), and removes it once the update is finished or undone.
 * While it is there, the folders "*.prev" hold the last program that worked. The server writes
 * update-started.txt when it starts during an update: from then on the new program is the good one,
 * even if setup was cut before it could say so.
 *
 * The program folder (Program Files) can only be written by administrators and by the services.
 */
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";

export interface UpdateMarker {
  /** The backup taken just before the database was changed. */
  backup?: string;
  /** When that backup started (nothing the agency typed is newer than this). */
  backupAt?: string;
  /** The database is being changed: it must go back to `backup` if the update does not finish. */
  db?: "changing";
  /** The service file is being changed: its old version is in "<file>.previous". */
  service?: "changing";
}

export const markerPath = (appDir: string) => join(appDir, "update-pending.json");
export const startedPath = (appDir: string) => join(appDir, "update-started.txt");

/** The marker, or null when no update is in progress. A damaged file counts as "nothing known". */
export function readMarker(appDir: string): UpdateMarker | null {
  if (!existsSync(markerPath(appDir))) return null;
  try {
    const value = JSON.parse(readFileSync(markerPath(appDir), "utf8")) as unknown;
    return value && typeof value === "object" ? (value as UpdateMarker) : {};
  } catch {
    return {};
  }
}

/** Complete or not at all, and on the disk before the next step (power cuts, no UPS). */
export function writeMarker(appDir: string, marker: UpdateMarker): void {
  const file = markerPath(appDir);
  const temp = `${file}.new`;
  const fd = openSync(temp, "w");
  try {
    writeSync(fd, JSON.stringify(marker));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
}

/** The update is finished: the marker goes first, so a cut here still means "finished". */
export function clearMarker(appDir: string): void {
  rmSync(markerPath(appDir), { force: true });
  rmSync(startedPath(appDir), { force: true });
}

/** Called by the server once it answers. Does nothing outside an update. */
export function markServerStarted(appDir: string): void {
  if (existsSync(markerPath(appDir))) writeFileSync(startedPath(appDir), new Date().toISOString());
}
