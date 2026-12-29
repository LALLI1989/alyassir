import { describe, expect, it } from "vitest";
import { judgeClock, trustedAtStart, trustedLater } from "./clock";

const MIN = 60_000;
const DAY = 86_400_000;
const T = Date.UTC(2026, 11, 28, 10, 0);

describe("the server's clock (owner decision 28/12/2026)", () => {
  const running = { from: T, to: T };

  it("while running: 10 minutes of tolerance both ways", () => {
    expect(judgeClock(T, running)).toBe("ok");
    expect(judgeClock(T - 10 * MIN, running)).toBe("ok");
    expect(judgeClock(T + 10 * MIN, running)).toBe("ok");
    expect(judgeClock(T - 11 * MIN, running)).toBe("back");
    expect(judgeClock(T + 11 * MIN, running)).toBe("jump");
  });

  it("the time that passes is not a jump", () => {
    expect(judgeClock(T + 14 * 3_600_000, trustedLater(running, 14 * 3_600_000))).toBe("ok");
  });

  it("after being off: up to 7 days without a question, then the manager confirms", () => {
    const start = trustedAtStart(T, "ok", 0);
    expect(judgeClock(T + 3 * DAY, start)).toBe("ok");
    expect(judgeClock(T + 7 * DAY, start)).toBe("ok");
    expect(judgeClock(T + 8 * DAY, start)).toBe("off");
    expect(judgeClock(T - DAY, start)).toBe("back");
  });

  it("first start with this check, or a server restored elsewhere: only the past is refused", () => {
    const start = trustedAtStart(T, "new", 0);
    expect(judgeClock(T + 90 * DAY, start)).toBe("ok");
    expect(judgeClock(T - DAY, start)).toBe("back");
    expect(judgeClock(T, trustedAtStart(null, "new", T))).toBe("ok");
  });

  it("a restart does not hide a doubt", () => {
    expect(judgeClock(T + 3 * DAY, trustedAtStart(T, "jump", 0))).toBe("jump");
    expect(judgeClock(T - 3 * DAY, trustedAtStart(T, "back", 0))).toBe("back");
    expect(judgeClock(T + 30 * DAY, trustedAtStart(T, "off", 0))).toBe("off");
    // The clock was put right while the server was off.
    expect(judgeClock(T + 5 * MIN, trustedAtStart(T, "jump", 0))).toBe("ok");
  });
});
