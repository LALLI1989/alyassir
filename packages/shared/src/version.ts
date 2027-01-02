/**
 * The version of the whole program: server, desktop app and installer always carry the same one
 * (owner decision 01/01/2027). Raise it with every publication, here and in the package.json files,
 * Cargo.toml and tauri.conf.json: a test compares them all, and the installer refuses to put an older
 * version over a newer one.
 */
export const APP_VERSION = "1.0.0";

/** Compares "major.minor.patch" versions. Returns <0, 0 or >0. Unknown parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
