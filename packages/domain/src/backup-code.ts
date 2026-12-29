/**
 * The code that locks every backup (owner decision 29/12/2026): 30 digits printed on paper, in 6 groups
 * of 5. The first 28 are random (about 93 bits), the last 2 let any screen notice a typing mistake at
 * once (the whole number leaves 1 when divided by 97). Pure: the random digits come in.
 */
export const BACKUP_CODE_LENGTH = 30;
export const BACKUP_CODE_GROUP = 5;
const RANDOM_DIGITS = BACKUP_CODE_LENGTH - 2;

function remainder(digits: string): number {
  let r = 0;
  for (const d of digits) r = (r * 10 + Number(d)) % 97;
  return r;
}

/** The whole code from its 28 random digits (0 to 9). */
export function makeBackupCode(random: ArrayLike<number>): string {
  if (random.length < RANDOM_DIGITS) throw new Error("not enough random digits");
  let body = "";
  for (let i = 0; i < RANDOM_DIGITS; i++) {
    const d = random[i] as number;
    if (!Number.isInteger(d) || d < 0 || d > 9) throw new Error("not a digit");
    body += String(d);
  }
  return body + String(98 - remainder(`${body}00`)).padStart(2, "0");
}

/** "12345-67890-..." as printed. */
export function formatBackupCode(code: string): string {
  return (code.match(new RegExp(`.{1,${BACKUP_CODE_GROUP}}`, "g")) ?? []).join("-");
}

/**
 * What was typed, as 30 digits, or null when it cannot be the code (a wrong length or a typing mistake).
 * Spaces, dashes and Arabic digits are accepted.
 */
export function normalizeBackupCode(input: string): string | null {
  const s = input
    .replace(/[\s\-\u2010-\u2015\u200e\u200f]/g, "")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  if (s.length !== BACKUP_CODE_LENGTH || !/^\d+$/.test(s)) return null;
  return remainder(s) === 1 ? s : null;
}
