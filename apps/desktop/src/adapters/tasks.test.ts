import { describe, expect, it, vi } from "vitest";
import { untilDone } from "./tasks";

const noWait = () => Promise.resolve();

describe("long operations", () => {
  it("an ordinary answer is given as it is, without another question", async () => {
    const ask = vi.fn();
    expect(await untilDone({ files: [] }, ask, noWait)).toEqual({ files: [] });
    expect(await untilDone(null, ask, noWait)).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks until the result is there", async () => {
    const ask = vi.fn().mockResolvedValueOnce({ pendingTask: "a1" }).mockResolvedValueOnce({ restored: "x.dump" });
    expect(await untilDone({ pendingTask: "a1" }, ask, noWait)).toEqual({ restored: "x.dump" });
    expect(ask.mock.calls).toEqual([["/api/tasks/a1"], ["/api/tasks/a1"]]);
  });

  it("the error of the operation reaches the screen", async () => {
    const ask = vi.fn().mockRejectedValue({ code: "RESTORE_FAILED" });
    await expect(untilDone({ pendingTask: "a1" }, ask, noWait)).rejects.toEqual({ code: "RESTORE_FAILED" });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("a short network cut does not lose the operation, a long one is told", async () => {
    const back = vi.fn().mockRejectedValueOnce({ code: "NETWORK" }).mockRejectedValueOnce({ code: "NETWORK" }).mockResolvedValueOnce({ ok: true });
    expect(await untilDone({ pendingTask: "a1" }, back, noWait)).toEqual({ ok: true });
    const gone = vi.fn().mockRejectedValue({ code: "NETWORK" });
    await expect(untilDone({ pendingTask: "a1" }, gone, noWait)).rejects.toEqual({ code: "NETWORK" });
    expect(gone).toHaveBeenCalledTimes(21);
  });
});
