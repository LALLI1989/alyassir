import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { SetupLog } from "./log";
import { SetupError } from "./steps";

/** Well-known Windows SIDs: identical on Arabic, French and English Windows. */
export const SID = {
  administrators: "*S-1-5-32-544",
  system: "*S-1-5-18",
  networkService: "*S-1-5-20",
} as const;

/** What an account may do in a folder: read and run, change, or everything. */
export interface Grant {
  sid: string;
  rights: "RX" | "M" | "F";
}

/**
 * Windows gives every service an account of its own ("NT SERVICE", then the service's name): no password,
 * the rights of an ordinary user, and what it is granted by name. Its SID comes from the service's name
 * alone, but icacls accepts it only once the service is installed.
 */
export function serviceSid(service: string): string {
  const hash = createHash("sha1").update(Buffer.from(service.toUpperCase(), "utf16le")).digest();
  return `*S-1-5-80-${[0, 4, 8, 12, 16].map((i) => hash.readUInt32LE(i)).join("-")}`;
}
export const ownAccount = (service: string): string => `NT SERVICE\\${service}`;

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  timeoutMs?: number;
  /** Do not throw on a non-zero exit code. */
  allowFail?: boolean;
  /** Error code to throw on failure. */
  code?: string;
}

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

export function run(log: SetupLog, file: string, args: string[], options: RunOptions & { display?: string } = {}): RunResult {
  log.info(`RUN ${options.display ?? `${file} ${args.join(" ")}`}`);
  const result = spawnSync(file, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: options.timeoutMs ?? 120_000,
  });
  const out: RunResult = {
    status: result.status ?? -1,
    stdout: result.stdout ?? "",
    stderr: (result.stderr ?? "") + (result.error ? ` ${result.error.message}` : ""),
  };
  if (out.stdout.trim()) log.info(`  stdout: ${out.stdout.trim().slice(0, 2000)}`);
  const stderr = out.stderr
    .replace(/#< CLIXML/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/_x000D__x000A_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (stderr) log.info(`  stderr: ${stderr.slice(0, 2000)}`);
  if (out.status !== 0 && !options.allowFail) {
    throw new SetupError(options.code ?? "E_COMMAND", `${file} exited with ${out.status}`);
  }
  return out;
}

/** Runs a PowerShell script without any quoting problems (-EncodedCommand). */
export function powershell(log: SetupLog, script: string, options: RunOptions = {}): RunResult {
  // Silence PowerShell progress output (it pollutes stderr with CLIXML).
  const encoded = Buffer.from(`$ProgressPreference='SilentlyContinue'; ${script}`, "utf16le").toString("base64");
  // Log the script itself (scripts never contain secrets; those are passed as environment variables).
  const display = `powershell: ${script.replace(/\s+/g, " ").trim().slice(0, 300)}`;
  // Windows PowerShell must use its own modules: an inherited PSModulePath (e.g. from PowerShell 7)
  // breaks built-in features such as the Cert: drive.
  const env = { ...(options.env ?? process.env) };
  for (const key of Object.keys(env)) if (key.toLowerCase() === "psmodulepath") delete env[key];
  return run(log, "powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-EncodedCommand", encoded], { ...options, env, display });
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** "Running", "Stopped", ... or null when the service does not exist. */
export function serviceStatus(log: SetupLog, name: string): string | null {
  const res = powershell(log,
    `$s = Get-Service -Name ${psQuote(name)} -ErrorAction SilentlyContinue; if ($s) { $s.Status.ToString() }`,
    { allowFail: true });
  const status = res.stdout.trim();
  return status === "" ? null : status;
}

export function startService(log: SetupLog, name: string, code: string): void {
  powershell(log, `$ErrorActionPreference='Stop'; Start-Service -Name ${psQuote(name)}`, { code });
}

export function stopService(log: SetupLog, name: string): void {
  if (serviceStatus(log, name) === null) return;
  powershell(log, `Stop-Service -Name ${psQuote(name)} -Force -ErrorAction SilentlyContinue`, { allowFail: true });
}

/** The account a service runs with ("LocalSystem", "NT SERVICE\\..."); "" when it cannot be read. */
export function serviceAccount(log: SetupLog, name: string): string {
  return powershell(log, `(Get-ItemProperty -LiteralPath ('HKLM:\\SYSTEM\\CurrentControlSet\\Services\\' + ${psQuote(name)})).ObjectName`, { allowFail: true }).stdout.trim();
}

/** Takes effect at the next start of the service. No password: Windows manages these accounts. */
export function setServiceAccount(log: SetupLog, name: string, account: string): void {
  run(log, "sc.exe", ["config", name, "obj=", account], { code: "E_SERVICE_ACCOUNT" });
}

const aclArgs = (grants: Grant[]) => grants.flatMap((g) => ["/grant:r", `${g.sid}:(OI)(CI)${g.rights}`]);

/** Gives an account rights in a folder and everything inside, leaving the rights of the others as they are. */
export function grantAcl(log: SetupLog, dir: string, grant: Grant, options: RunOptions = {}): boolean {
  return run(log, "icacls.exe", [dir, ...aclArgs([grant]), "/Q"], { code: "E_ACL", ...options }).status === 0;
}

/** Restrict a folder to Administrators + SYSTEM (+ others named), dropping inherited rights (e.g. Users). */
export function restrictAcl(log: SetupLog, dir: string, others: Grant[] = []): void {
  const grants = aclArgs([{ sid: SID.administrators, rights: "F" }, { sid: SID.system, rights: "F" }, ...others]);
  // Set the rights on the folder itself only...
  run(log, "icacls.exe", [dir, "/inheritance:r", ...grants, "/Q"], { code: "E_ACL" });
  // ...then make everything inside inherit exactly those rights (and drop any other explicit rights).
  if (readdirSync(dir).length > 0) {
    run(log, "icacls.exe", [join(dir, "*"), "/reset", "/T", "/C", "/Q"], { code: "E_ACL" });
  }
}

/** SID of the account running setup, e.g. "S-1-5-21-...". */
export function currentUserSid(log: SetupLog): string {
  const res = run(log, "whoami.exe", ["/user", "/fo", "csv", "/nh"], { code: "E_ACL" });
  const match = /"(S-1-[0-9-]+)"/.exec(res.stdout);
  if (!match?.[1]) throw new SetupError("E_ACL", "Could not read the current user SID");
  return match[1];
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs: number, intervalMs = 1000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(intervalMs);
  }
  return false;
}
