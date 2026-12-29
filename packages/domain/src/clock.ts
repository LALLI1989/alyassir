/**
 * Can the clock of the server computer be trusted? (owner decision 28/12/2026). Pure functions.
 * The server remembers the last time it saw and how long it has been running since: it knows between
 * which two instants the real time must be. A clock outside of them is doubtful:
 * - "back": more than 10 minutes earlier than possible;
 * - "jump": more than 10 minutes later, while the server was running;
 * - "off": the server was off for more than 7 days (or the clock was moved while it was off).
 */
export type ClockState = "new" | "ok" | "back" | "jump" | "off";

export const CLOCK_TOLERANCE_MS = 10 * 60_000;
export const CLOCK_OFF_LIMIT_MS = 7 * 86_400_000;

/** The real time is between `from` and `to` (milliseconds, `to` may be Infinity). */
export interface TrustedTime {
  from: number;
  to: number;
}

/**
 * What is known when the server starts. `new`: first start with this check, or a server restored on
 * another computer: how long it was off says nothing, only "not before the last time seen" counts.
 * A clock already found too far ahead stays doubtful after a restart.
 */
export function trustedAtStart(lastSeen: number | null, state: ClockState, now: number): TrustedTime {
  const from = lastSeen ?? now;
  if (state === "new") return { from, to: Infinity };
  return { from, to: state === "jump" ? from : from + CLOCK_OFF_LIMIT_MS };
}

/** `trusted` after `passed` more milliseconds. */
export function trustedLater(trusted: TrustedTime, passed: number): TrustedTime {
  return { from: trusted.from + passed, to: trusted.to + passed };
}

export function judgeClock(now: number, trusted: TrustedTime): Exclude<ClockState, "new"> {
  if (now < trusted.from - CLOCK_TOLERANCE_MS) return "back";
  if (now > trusted.to + CLOCK_TOLERANCE_MS) return trusted.to === trusted.from ? "jump" : "off";
  return "ok";
}
