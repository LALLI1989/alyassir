import { hostname, networkInterfaces } from "node:os";

export const SERVER_PORT = Symbol("SERVER_PORT");

/**
 * Addresses for the other computers. The computer's name comes first: it does not change when the
 * router gives the server a new number after a restart (review 02/11/2026). The certificate is
 * checked by its fingerprint, so the name works with the same certificate.
 */
export function lanUrls(port: number, name: string = hostname()): string[] {
  const urls: string[] = [];
  const host = name.trim();
  if (/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(host)) urls.push(`https://${host}:${port}`);
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family !== "IPv4" || ni.internal || ni.address.startsWith("169.254.")) continue;
      urls.push(`https://${ni.address}:${port}`);
    }
  }
  return urls;
}
