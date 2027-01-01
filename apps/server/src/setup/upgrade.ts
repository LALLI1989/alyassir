/**
 * Update of an installed server (SPEC 6.3). The installer has already stopped both services, put the
 * old program aside ("*.prev") and copied the new one. Order: start database -> full backup ->
 * migrations -> service settings -> start -> health check. If a step fails, the database is restored
 * from the backup taken a minute earlier, and the installer puts the old program back and starts it
 * (28/12/2026): the agency's data is never lost and the agency goes on working.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { migrate } from "@alyassir/db";
import { prunePreUpdate } from "../backups/files";
import { loadDump, sha256File, writeFingerprint } from "../backups/pg";
import type { BackupConfig } from "../config";
import { SERVER_VERSION } from "../version";
import {
  API_SERVICE,
  APP_ROLE,
  DB_NAME,
  PG_SERVICE,
  bootstrapData,
  certFingerprint,
  dbUrl,
  ensureAppRole,
  firewallRuleName,
  hasManager,
  lanUrls,
  localUrl,
  logPostgresDiagnostics,
  logServiceTail,
  openBackupFolder,
  openFirewall,
  paths,
  pgReady,
  protectFolders,
  readBootstrap,
  readSecrets,
  readWinswEnv,
  secret,
  serviceEnv,
  stateFilePath,
  waitHealthy,
  winswXml,
  withClient,
  writeResult,
  writeSecrets,
  type Bootstrap,
  type ProvisionState,
  type Secrets,
  type SetupResult,
} from "./common";
import { SetupLog } from "./log";
import { SetupError, runSteps, type Step } from "./steps";
import { clearMarker, forgetStarted, readMarker, writeMarker, type UpdateMarker } from "./update-marker";
import { ownAccount, run, serviceAccount, serviceStatus, setServiceAccount, startService, stopService, waitFor } from "./windows";

export interface UpgradeOptions {
  appDir: string;
  resultFile: string;
  /** Only needed when the installation has no manager yet (installed by Phase 0). */
  bootstrapFile?: string;
  simulateFailureAt?: string;
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
}

/** The installed server: its state file and its folders. */
function installed(appDir: string): { state: ProvisionState; p: ReturnType<typeof paths> } {
  const file = stateFilePath(appDir);
  if (!existsSync(file)) throw new SetupError("E_NOT_INSTALLED", "No server installation found");
  const state = JSON.parse(readFileSync(file, "utf8")) as ProvisionState;
  return { state, p: paths(appDir, state.dataDir) };
}

async function ensurePostgres(log: SetupLog, p: ReturnType<typeof paths>): Promise<void> {
  if (serviceStatus(log, PG_SERVICE) !== "Running") startService(log, PG_SERVICE, "E_PG_START");
  if (!(await waitFor(() => pgReady(log, p.pgBin), 90_000))) {
    logPostgresDiagnostics(log, p.pgBin, p.pgData);
    throw new SetupError("E_PG_START", "PostgreSQL did not become ready");
  }
}

/** The database as the backup tools see it. */
function databaseTools(p: ReturnType<typeof paths>, secrets: Secrets): BackupConfig {
  return {
    pgBin: p.pgBin,
    superUrl: dbUrl(secrets.pgSuperuser, secrets.pgSuperPassword, "postgres"),
    ownerUrl: dbUrl(secrets.dbUser, secrets.dbPassword),
    dbName: DB_NAME,
    dbOwner: secrets.dbUser,
    internalDir: p.backupDir,
    keyFile: p.backupKeyFile,
  };
}

/**
 * Did somebody work on this database after the backup of a cut update? Then that update was in fact
 * finished, and the backup must never replace the live data.
 */
export async function usedSince(ownerUrl: string, backupAt: string | undefined): Promise<boolean> {
  if (!backupAt) return true;
  try {
    return await withClient(ownerUrl, async (c) => {
      const res = await c.query("SELECT 1 FROM audit_log WHERE at > $1 AND user_id IS NOT NULL AND action <> 'system.install' LIMIT 1", [backupAt]);
      return (res.rowCount ?? 0) > 0;
    });
  } catch (error) {
    // No database, or no audit table in it: a restore was cut in the middle, nothing to protect.
    const code = (error as { code?: string }).code;
    if (code === "3D000" || code === "42P01") return false;
    throw error;
  }
}

/**
 * Puts the database and the service file back as they were before the update, if they were touched.
 * `sameRun`: the update that made the backup is still running (nobody could work since).
 * Returns false when the database was kept because somebody worked on it since.
 */
export async function undoChanges(log: SetupLog, appDir: string, p: { winswXml: string; dataDir: string }, cfg: BackupConfig, sameRun = false): Promise<boolean> {
  const marker = readMarker(appDir);
  if (!marker) return true;
  let left: UpdateMarker = marker;
  if (left.db === "changing") {
    if (!left.backup || !existsSync(left.backup)) throw new SetupError("E_RESTORE", "The backup taken before the update is missing");
    if (!sameRun && (await usedSince(cfg.ownerUrl, left.backupAt))) {
      log.info("The database was used after the backup of the update: it is kept as it is");
      return false;
    }
    log.info(`Restoring the database from ${left.backup}`);
    try {
      await loadDump(cfg, left.backup);
    } catch (error) {
      throw new SetupError("E_RESTORE", error instanceof Error ? error.message : String(error));
    }
    log.info("Database restored as it was before the update");
    left = { ...left, db: undefined };
    writeMarker(appDir, left);
  }
  if (left.service === "changing") {
    if (existsSync(`${p.winswXml}.previous`)) writeFileSync(p.winswXml, readFileSync(`${p.winswXml}.previous`));
    // The program before may need the rights it had (the versions before 1.0.0 ran as the whole computer).
    if (left.account) setServiceAccount(log, API_SERVICE, left.account);
    writeMarker(appDir, { ...left, service: undefined, account: undefined });
  }
  // The new program did not make it, even if it started for a moment.
  forgetStarted(appDir, p.dataDir);
  return true;
}

/**
 * For the installer, after a failed or cancelled update and before the old program files come back:
 * the database and the service file as they were. Does nothing when `upgrade` already did it.
 */
export async function rollbackUpdate(appDir: string): Promise<void> {
  const { p } = installed(appDir);
  const log = new SetupLog(join(p.logDir, "setup.log"));
  if (!readMarker(appDir)) return;
  const secrets = readSecrets(p.secretsFile);
  for (const s of Object.values(secrets)) if (typeof s === "string" && s.length >= 16) log.addSecret(s);
  log.info("Going back to the program and the data before the update");
  try {
    stopService(log, API_SERVICE);
    await ensurePostgres(log, p);
    if (!(await undoChanges(log, appDir, p, databaseTools(p, secrets)))) throw new SetupError("E_RESTORE", "The database was used since: only the new program can open it");
  } catch (error) {
    log.info(`Going back FAILED: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

/** For the installer, once the old program files are back: starts the server and waits until it answers. */
export async function startPrevious(appDir: string): Promise<void> {
  const { state, p } = installed(appDir);
  const log = new SetupLog(join(p.logDir, "setup.log"));
  try {
    await ensurePostgres(log, p);
    if (serviceStatus(log, API_SERVICE) !== "Running") startService(log, API_SERVICE, "E_SERVICE_START");
    await waitHealthy(log, state.port, certFingerprint(p.cerPath));
    log.info("The program from before the update works again");
  } catch (error) {
    logServiceTail(log, p.logDir);
    log.info(`Starting the previous program FAILED: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

export async function upgrade(o: UpgradeOptions): Promise<SetupResult> {
  const { state, p } = installed(o.appDir);
  mkdirSync(p.logDir, { recursive: true });
  const log = new SetupLog(join(p.logDir, "setup.log"));
  log.info(`Upgrade start: to version ${SERVER_VERSION} (installed: ${state.version ?? "0.0.1"})`);

  let secrets: Secrets = readSecrets(p.secretsFile);
  const oldEnv = existsSync(p.winswXml) ? readWinswEnv(readFileSync(p.winswXml, "utf8")) : {};
  // Phase 0 kept the certificate password only in the service file.
  secrets = {
    ...secrets,
    pfxPassphrase: secrets.pfxPassphrase ?? oldEnv.ALYASSIR_TLS_PFX_PASSPHRASE,
    appUser: APP_ROLE,
    appPassword: secrets.appPassword ?? secret(),
    jwtSecret: secrets.jwtSecret ?? secret(48),
  };
  for (const s of Object.values(secrets)) if (typeof s === "string" && s.length >= 16) log.addSecret(s);
  if (!secrets.pfxPassphrase) throw new SetupError("E_UPGRADE_SECRETS", "Certificate password not found");

  const superUrl = dbUrl(secrets.pgSuperuser, secrets.pgSuperPassword, "postgres");
  const ownerUrl = dbUrl(secrets.dbUser, secrets.dbPassword);
  let bootstrap: Bootstrap | null = null;
  let fingerprint = "";
  const cfg = databaseTools(p, secrets);
  let preUpdate = "";
  // What the marker knows: from a cut update (its backup), then from this one.
  const mark = (change: UpdateMarker) => writeMarker(o.appDir, { ...readMarker(o.appDir), ...change });

  const undo = async (): Promise<void> => {
    stopService(log, API_SERVICE);
    await undoChanges(log, o.appDir, p, cfg, true);
  };

  const steps: Step[] = [
    {
      name: "preflight",
      code: "E_PREFLIGHT",
      run: () => {
        if (o.bootstrapFile && existsSync(o.bootstrapFile)) {
          bootstrap = readBootstrap(o.bootstrapFile, log);
          log.addSecret(bootstrap.managerPassword);
        }
        if (serviceStatus(log, PG_SERVICE) === null || serviceStatus(log, API_SERVICE) === null) {
          throw new SetupError("E_NOT_INSTALLED", "Alyassir services are missing");
        }
        stopService(log, API_SERVICE);
      },
    },
    {
      name: "pg-start",
      code: "E_PG_START",
      run: () => ensurePostgres(log, p),
    },
    {
      // An earlier update was cut (power cut) after it began to change the database: start again from its backup.
      name: "recover",
      code: "E_RESTORE",
      run: async () => void (await undoChanges(log, o.appDir, p, cfg)),
    },
    {
      name: "backup",
      code: "E_BACKUP",
      run: async () => {
        // Automatic full backup before any migration (SPEC 6.3).
        mkdirSync(p.backupDir, { recursive: true });
        protectFolders(log, p);
        const backupAt = new Date().toISOString();
        const backupFile = join(p.backupDir, `pre-update-${stamp()}.dump`);
        const env = { ...process.env, PGPASSWORD: secrets.pgSuperPassword };
        run(log, join(p.pgBin, "pg_dump.exe"), ["-h", "127.0.0.1", "-p", "5433", "-U", secrets.pgSuperuser, "-Fc", "-f", backupFile, DB_NAME], {
          code: "E_BACKUP",
          env,
          timeoutMs: 600_000,
        });
        // Readability check: the archive must list its contents.
        run(log, join(p.pgBin, "pg_restore.exe"), ["--list", backupFile], { code: "E_BACKUP" });
        const hash = await sha256File(backupFile);
        writeFingerprint(backupFile, hash);
        preUpdate = backupFile;
        mark({ backup: backupFile, backupAt });
        log.info(`Backup OK: ${backupFile} sha256=${hash}`);
      },
    },
    {
      name: "roles",
      code: "E_DB_ROLES",
      run: async () => {
        await ensureAppRole(superUrl, secrets.appPassword ?? "");
        writeSecrets(log, p.secretsFile, secrets, p.secretDir);
      },
    },
    {
      name: "migrations",
      code: "E_MIGRATION",
      run: async () => {
        mark({ db: "changing" });
        try {
          const applied = await migrate(ownerUrl);
          log.info(`Migrations applied: ${applied.join(", ") || "none"}`);
        } catch (error) {
          // Earlier migrations of this run may be committed: go back to the backup.
          await undo();
          throw error;
        }
      },
      undo,
    },
    {
      name: "bootstrap",
      code: "E_BOOTSTRAP",
      run: async () => {
        if (await hasManager(ownerUrl)) return;
        if (!bootstrap) throw new SetupError("E_BOOTSTRAP_NEEDED", "This installation has no manager yet");
        await bootstrapData(ownerUrl, bootstrap);
      },
    },
    {
      name: "service-config",
      code: "E_SERVICE_INSTALL",
      run: async () => {
        const previous = existsSync(p.winswXml) ? readFileSync(p.winswXml, "utf8") : "";
        if (previous) writeFileSync(`${p.winswXml}.previous`, previous);
        mark({ service: "changing", account: serviceAccount(log, API_SERVICE) || undefined });
        writeFileSync(p.winswXml, winswXml({
          nodeExe: p.nodeExe,
          mainJs: p.mainJs,
          workDir: join(o.appDir, "server"),
          logDir: p.logDir,
          env: serviceEnv({
            port: state.port,
            pfxPath: p.pfxPath,
            pfxPassphrase: secrets.pfxPassphrase ?? "",
            appPassword: secrets.appPassword ?? "",
            jwtSecret: secrets.jwtSecret ?? "",
            pgBin: p.pgBin,
            dataDir: state.dataDir,
            secretsFile: p.secretsFile,
          }),
        }));
        protectFolders(log, p);
        const agency = await withClient(ownerUrl, (c) => c.query<{ dir: string }>("SELECT backup_dir AS dir FROM agency_settings WHERE id = 1"));
        openBackupFolder(log, agency.rows[0]?.dir ?? "");
        // Since 1.0.0 the server no longer runs as the whole computer (LocalSystem), but with its own account.
        setServiceAccount(log, API_SERVICE, ownAccount(API_SERVICE));
      },
      // Undone with the database (undoChanges).
    },
    {
      name: "api-start",
      code: "E_SERVICE_START",
      run: async () => {
        startService(log, API_SERVICE, "E_SERVICE_START");
        fingerprint = certFingerprint(p.cerPath);
        try {
          await waitHealthy(log, state.port, fingerprint);
        } catch (error) {
          logServiceTail(log, p.logDir);
          throw error;
        }
      },
      undo: () => stopService(log, API_SERVICE),
    },
    {
      // A new router makes Windows call the network "public": the other computers must still come in. Only adds
      // what is missing, so going back to the program before needs nothing.
      name: "firewall",
      code: "E_FIREWALL",
      run: () => openFirewall(log, state.firewallRule || firewallRuleName(state.port), state.port, { allowFail: true }),
    },
    {
      name: "state",
      code: "E_STATE",
      run: () => {
        writeFileSync(stateFilePath(o.appDir), JSON.stringify({ ...state, bootstrapped: true, version: SERVER_VERSION }, null, 2));
      },
    },
  ];

  const outcome = await runSteps(steps, log, o.simulateFailureAt);
  const result: SetupResult = outcome.ok
    ? { ok: true, port: state.port, urls: lanUrls(state.port), localUrl: localUrl(state.port), fingerprint, dataDir: state.dataDir }
    : { ok: false, errorCode: outcome.errorCode, failedStep: outcome.failedStep, message: outcome.message };
  writeResult(log, o.resultFile, result);
  // Last: from here the new program is the good one, whatever happens to setup.
  if (outcome.ok) {
    clearMarker(o.appDir, state.dataDir);
    try {
      const removed = prunePreUpdate(p.backupDir, preUpdate);
      if (removed.length) log.info(`Old backups from before earlier updates removed: ${removed.join(", ")}`);
    } catch (error) {
      log.info(`Old backups not removed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}

/** For the installer: does this installation still need the first manager? */
export function needsBootstrap(appDir: string): boolean {
  const file = stateFilePath(appDir);
  if (!existsSync(file)) return true;
  return (JSON.parse(readFileSync(file, "utf8")) as ProvisionState).bootstrapped !== true;
}

export { DB_NAME };
