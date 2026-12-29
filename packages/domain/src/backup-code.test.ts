import { describe, expect, it } from "vitest";
import { formatBackupCode, makeBackupCode, normalizeBackupCode } from "./index";

const random = Array.from({ length: 28 }, (_, i) => (i * 7 + 3) % 10);
const code = makeBackupCode(random);

describe("the 30-digit code that locks the backups (owner decision 29/12/2026)", () => {
  it("30 digits, printed in 6 groups of 5", () => {
    expect(code).toMatch(/^\d{30}$/);
    expect(formatBackupCode(code)).toMatch(/^\d{5}(-\d{5}){5}$/);
    expect(makeBackupCode(random)).toBe(code);
    expect(makeBackupCode(Array.from({ length: 28 }, () => 0))).toBe(`${"0".repeat(28)}98`);
  });

  it("accepts spaces, dashes and Arabic digits", () => {
    expect(normalizeBackupCode(formatBackupCode(code))).toBe(code);
    expect(normalizeBackupCode(` ${formatBackupCode(code).replace(/-/g, " ")} `)).toBe(code);
    expect(normalizeBackupCode(code.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d))))).toBe(code);
  });

  it("notices any wrong digit, two digits exchanged, and a wrong length", () => {
    for (let i = 0; i < code.length; i++) {
      const wrong = code.slice(0, i) + String((Number(code[i]) + 1) % 10) + code.slice(i + 1);
      expect(normalizeBackupCode(wrong)).toBeNull();
      if (i > 0 && code[i] !== code[i - 1]) expect(normalizeBackupCode(code.slice(0, i - 1) + code[i] + code[i - 1] + code.slice(i + 1))).toBeNull();
    }
    expect(normalizeBackupCode(code.slice(1))).toBeNull();
    expect(normalizeBackupCode(`${code.slice(0, 29)}x`)).toBeNull();
    expect(normalizeBackupCode("")).toBeNull();
  });

  it("refuses to make a code from bad random digits", () => {
    expect(() => makeBackupCode([1, 2, 3])).toThrow();
    expect(() => makeBackupCode(Array.from({ length: 28 }, () => 12))).toThrow();
  });
});
