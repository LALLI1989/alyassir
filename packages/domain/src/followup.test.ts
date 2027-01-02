import { describe, expect, it } from "vitest";
import { smsParts } from "@alyassir/shared";
import { claimDateProblem, claimReopen, isInstalmentReminded, lastDeclarationDay, normalizeGatewayUrl, renderTemplate, toSmsNumber, toWhatsappNumber, whatsappLink } from "./index";

const year = { startDate: "2026-01-01", endDate: "2026-12-31", validity: "active" as const, cancelledOn: null };

describe("claims: cover and 5 days to declare (owner decisions 28/10/2026)", () => {
  it("accident on the last day, declared 04/01: accepted", () => {
    expect(lastDeclarationDay("2026-12-31")).toBe("2027-01-04");
    expect(claimDateProblem(year, "2026-12-31", "2027-01-04")).toBeNull();
  });
  it("declared 05/01: too late", () => {
    expect(claimDateProblem(year, "2026-12-31", "2027-01-05")).toBe("late_declaration");
  });
  it("before the start, or after the end: refused", () => {
    expect(claimDateProblem(year, "2025-12-15", "2025-12-16")).toBe("before_start");
    expect(claimDateProblem(year, "2027-01-01", "2027-01-02")).toBe("after_cover");
  });
  it("annulled: never covered; cancelled: covered up to the cancellation day", () => {
    expect(claimDateProblem({ ...year, validity: "annulled" }, "2026-03-01", "2026-03-02")).toBe("annulled");
    const cancelled = { ...year, validity: "cancelled" as const, cancelledOn: "2026-06-30" };
    expect(claimDateProblem(cancelled, "2026-06-30", "2026-07-01")).toBeNull();
    expect(claimDateProblem(cancelled, "2026-07-01", "2026-07-02")).toBe("after_cover");
  });
  it("an accident cannot be in the future; a declaration the same day is fine", () => {
    expect(claimDateProblem(year, "2026-05-10", "2026-05-09")).toBe("accident_in_future");
    expect(claimDateProblem(year, "2026-05-10", "2026-05-10")).toBeNull();
  });
  it("closed and rejected claims come back only by the manager", () => {
    expect(claimReopen("closed", "processing")).toBe(true);
    expect(claimReopen("rejected", "declared")).toBe(true);
    expect(claimReopen("expertise", "processing")).toBe(false);
    expect(claimReopen("closed", "closed")).toBe(false);
  });
});

describe("WhatsApp (SPEC 18.4)", () => {
  it("local numbers become international, without +", () => {
    expect(toWhatsappNumber("0612345678")).toBe("212612345678");
    expect(toWhatsappNumber("07 12 34 56 78")).toBe("212712345678");
    expect(toWhatsappNumber("0522334455")).toBe("212522334455");
    expect(toWhatsappNumber("+33612345678")).toBe("33612345678");
    expect(toWhatsappNumber("0033612345678")).toBe("33612345678");
    expect(toWhatsappNumber("0808123456")).toBe("212808123456");
    expect(toWhatsappNumber("12345")).toBeNull();
  });
  it("the link carries the message, fully encoded; too long for Windows: the conversation alone, the text is pasted", () => {
    const short = whatsappLink("212612345678", "L'échéance (1 500,00 MAD) *demain* !");
    expect(short.paste).toBe(false);
    // The desktop app opens encoded links only.
    expect(short.url).toMatch(/^https:\/\/wa\.me\/212612345678\?text=[A-Za-z0-9%._~-]+$/);
    expect(decodeURIComponent(short.url.split("text=")[1] ?? "")).toBe("L'échéance (1 500,00 MAD) *demain* !");
    expect(whatsappLink("212612345678", "a".repeat(1_500)).paste).toBe(false);
    expect(whatsappLink("212612345678", "سلام ".repeat(100))).toEqual({ url: "https://wa.me/212612345678", paste: true });
  });
  it("fills the template; unknown names stay", () => {
    expect(renderTemplate("Bonjour {client}, police {policy}, reste {remaining} {x}", { client: "Said", policy: "POL-1", remaining: "1 500,00 MAD" })).toBe(
      "Bonjour Said, police POL-1, reste 1 500,00 MAD {x}",
    );
  });
});

describe("reminders (SPEC 18.2)", () => {
  it("an instalment due 10/11 is reminded from 07/11", () => {
    expect(isInstalmentReminded("2026-11-10", "2026-11-06", 3)).toBe(false);
    expect(isInstalmentReminded("2026-11-10", "2026-11-07", 3)).toBe(true);
    expect(isInstalmentReminded("2026-11-10", "2026-11-12", 3)).toBe(true);
  });
});

describe("SMS by the agency's phone (owner decision 08/12/2026)", () => {
  it("goes to mobiles only: 06 and 07, or a foreign number; a Moroccan landline cannot receive it", () => {
    expect(toSmsNumber("0612345678")).toBe("+212612345678");
    expect(toSmsNumber("07 12 34 56 78")).toBe("+212712345678");
    expect(toSmsNumber("+212 6 61 23 45 67")).toBe("+212661234567");
    expect(toSmsNumber("0522334455")).toBe("landline");
    expect(toSmsNumber("+212522334455")).toBe("landline");
    expect(toSmsNumber("0808123456")).toBe("landline");
    expect(toSmsNumber("0033612345678")).toBe("+33612345678");
    expect(toSmsNumber("12")).toBeNull();
  });

  it("the phone's address as the app shows it: http:// and the port 8080 are added", () => {
    expect(normalizeGatewayUrl("192.168.1.50:8080")).toBe("http://192.168.1.50:8080");
    expect(normalizeGatewayUrl(" 192.168.1.50 ")).toBe("http://192.168.1.50:8080");
    expect(normalizeGatewayUrl("http://192.168.1.50:8080/")).toBe("http://192.168.1.50:8080");
    expect(normalizeGatewayUrl("http://phone.local:80")).toBe("http://phone.local:80");
    expect(normalizeGatewayUrl("https://192.168.1.50:8443")).toBe("https://192.168.1.50:8443");
    expect(normalizeGatewayUrl("http://192.168.1.50:8080/message")).toBeNull();
    expect(normalizeGatewayUrl("ftp://192.168.1.50")).toBeNull();
    expect(normalizeGatewayUrl("http://user:pw@192.168.1.50")).toBeNull();
    expect(normalizeGatewayUrl("")).toBeNull();
  });

  it("counts the parts: 160 Latin characters, 70 as soon as one is not (Arabic)", () => {
    expect(smsParts("")).toBe(1);
    expect(smsParts("a".repeat(160))).toBe(1);
    expect(smsParts("a".repeat(161))).toBe(2);
    expect(smsParts("a".repeat(306))).toBe(2);
    expect(smsParts("a".repeat(307))).toBe(3);
    // "{" counts twice in the 7-bit alphabet.
    expect(smsParts("{".repeat(80))).toBe(1);
    expect(smsParts("{".repeat(81))).toBe(2);
    expect(smsParts("س".repeat(70))).toBe(1);
    expect(smsParts("س".repeat(71))).toBe(2);
    expect(smsParts("س".repeat(134))).toBe(2);
    expect(smsParts("س".repeat(135))).toBe(3);
    // One letter outside the alphabet ("ê", "°") makes the whole message 70 a part.
    expect(smsParts(`${"a".repeat(70)}ê`)).toBe(2);
    expect(smsParts("Votre police n° 123")).toBe(1);
  });
});
