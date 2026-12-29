/**
 * Locks a backup file with the agency's 30-digit code (owner decision 29/12/2026).
 *
 *   "ALYBAK01" | salt (16) | check (8) | nonce (12) | AES-256-GCM content | tag (16)
 *
 * scrypt(code, salt) gives the key and the check: every file has its own key, and a wrong code is told
 * apart from a damaged file. The first 44 bytes are authenticated with the content. The format is read
 * by every later version: a change needs a new name in the first 8 bytes.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { createReadStream, renameSync, rmSync, statSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { writeFingerprint } from "./pg";

const MAGIC = Buffer.from("ALYBAK01", "latin1");
const SALT = 16;
const CHECK = 8;
const NONCE = 12;
const TAG = 16;
const HEADER = MAGIC.length + SALT + CHECK + NONCE;

/** "code": locked with another code. "damaged": not a locked backup, cut, or changed. */
export class LockedFileError extends Error {
  constructor(readonly reason: "code" | "damaged") {
    super(reason === "code" ? "The backup is locked with another code" : "The locked backup is damaged");
  }
}

function derive(code: string, salt: Buffer): Promise<{ key: Buffer; check: Buffer }> {
  return new Promise((resolve, reject) => {
    scrypt(code, salt, 32 + CHECK, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, out) => {
      if (error) reject(error);
      else resolve({ key: out.subarray(0, 32), check: out.subarray(32) });
    });
  });
}

async function readAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  if (bytesRead !== length) throw new LockedFileError("damaged");
  return buffer;
}

/** The key of a locked file; throws LockedFileError when it is not one, or needs another code. */
async function openHeader(path: string, code: string): Promise<{ header: Buffer; key: Buffer; tag: Buffer; end: number }> {
  const size = statSync(path).size;
  if (size <= HEADER + TAG) throw new LockedFileError("damaged");
  const file = await open(path, "r");
  try {
    const header = await readAt(file, 0, HEADER);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new LockedFileError("damaged");
    const { key, check } = await derive(code, header.subarray(MAGIC.length, MAGIC.length + SALT));
    if (!timingSafeEqual(check, header.subarray(MAGIC.length + SALT, HEADER - NONCE))) throw new LockedFileError("code");
    return { header, key, tag: await readAt(file, size - TAG, TAG), end: size - TAG - 1 };
  } finally {
    await file.close();
  }
}

/** Is it a locked backup, whatever its name? */
export async function isLockedFile(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { bytesRead, buffer } = await file.read(Buffer.alloc(MAGIC.length), 0, MAGIC.length, 0);
    return bytesRead === MAGIC.length && buffer.equals(MAGIC);
  } finally {
    await file.close();
  }
}

/** Does this code open this file? (reads only its first bytes) */
export async function opensWith(path: string, code: string): Promise<boolean> {
  try {
    await openHeader(path, code);
    return true;
  } catch (error) {
    if (error instanceof LockedFileError && error.reason === "code") return false;
    throw error;
  }
}

/**
 * Opens a locked backup into `target` (null: only checks it). Returns the SHA-256 of the content.
 * Nothing is left in `target` when the file is damaged: the content counts only once its tag is right.
 */
export async function unlockFile(path: string, target: string | null, code: string): Promise<string> {
  const { header, key, tag, end } = await openHeader(path, code);
  const decipher = createDecipheriv("aes-256-gcm", key, header.subarray(HEADER - NONCE), { authTagLength: TAG });
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  const hash = createHash("sha256");
  const out = target === null ? null : await open(target, "w", 0o600);
  let done = false;
  try {
    const write = async (chunk: Buffer) => {
      hash.update(chunk);
      if (out && chunk.length) await out.appendFile(chunk);
    };
    for await (const chunk of createReadStream(path, { start: HEADER, end })) await write(decipher.update(chunk as Buffer));
    let last: Buffer;
    try {
      last = decipher.final();
    } catch {
      throw new LockedFileError("damaged");
    }
    await write(last);
    done = true;
  } finally {
    await out?.close();
    if (!done && target !== null) rmSync(target, { force: true });
  }
  return hash.digest("hex");
}

/**
 * Locks `plain` into `target` (complete or nothing), after reading the locked file back: its content
 * must be exactly the plain one (`plainSha256`). Writes the SHA-256 file of the locked file next to it.
 */
export async function lockFile(plain: string, target: string, code: string, plainSha256: string): Promise<{ sizeBytes: number; sha256: string }> {
  const salt = randomBytes(SALT);
  const nonce = randomBytes(NONCE);
  const { key, check } = await derive(code, salt);
  const header = Buffer.concat([MAGIC, salt, check, nonce]);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG });
  cipher.setAAD(header);
  const hash = createHash("sha256");
  const part = `${target}.part`;
  rmSync(part, { force: true });
  try {
    const out = await open(part, "w");
    try {
      const write = async (chunk: Buffer) => {
        if (!chunk.length) return;
        hash.update(chunk);
        await out.appendFile(chunk);
      };
      await write(header);
      for await (const chunk of createReadStream(plain)) await write(cipher.update(chunk as Buffer));
      await write(cipher.final());
      await write(cipher.getAuthTag());
      await out.sync();
    } finally {
      await out.close();
    }
    if ((await unlockFile(part, null, code)) !== plainSha256) throw new Error("the locked backup does not give back the same content");
    const sha256 = hash.digest("hex");
    renameSync(part, target);
    writeFingerprint(target, sha256);
    return { sizeBytes: statSync(target).size, sha256 };
  } finally {
    rmSync(part, { force: true });
  }
}
