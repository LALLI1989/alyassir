/**
 * Owner decision of 01/01/2027: a long operation goes on in the server whatever the computer that asked does.
 * After some seconds the answer is { pendingTask }, and GET /api/tasks/:id gives the result, or the error.
 * Also the list of the USB keys and external disks, from what Windows says.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businessDay, localClock } from "@alyassir/domain";
import type { BackupsDto, PendingTaskDto, ReportDto } from "@alyassir/shared";
import { BackupsService } from "../src/backups/backups.service";
import { UsbService, usbDrives } from "../src/backups/usb.service";
import { ApiException } from "../src/common/errors";
import { LongTasks } from "../src/common/long-task";
import { ReportsService } from "../src/reports/reports.service";
import { MANAGER, createEmployee, ownerQuery, startApp, type TestApp } from "./harness";

let t: TestApp;
let manager: string;
let tasks: LongTasks;
let open: () => void;
let gate: Promise<void>;
const hold = () => {
  gate = new Promise<void>((resolve) => {
    open = resolve;
  });
};
const payments = (body: Record<string, unknown> = {}, token = manager) => t.call("POST", "/api/reports/payments", { token, body: { language: "ar", ...body } });
const taskOf = (res: { body: unknown }) => (res.body as PendingTaskDto).pendingTask;
/** Without a session: a restore may have replaced it. */
const ask = (id: string) => t.call("GET", `/api/tasks/${id}`);

beforeAll(async () => {
  t = await startApp({ backup: true });
  manager = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
  tasks = t.app.get(LongTasks);
  // This month's USB copy is done: nothing is blocked, whatever the day the tests run.
  const now = new Date();
  await ownerQuery(
    t.db,
    `INSERT INTO usb_backup_gates (month, due_on, remind_from, block_from, done_at, done_by)
     VALUES ($1, $2, now() - interval '2 days', now() - interval '1 day', now(), (SELECT id FROM users WHERE role = 'manager'))
     ON CONFLICT (month) DO UPDATE SET done_at = now(), done_by = EXCLUDED.done_by`,
    [localClock(now).day.slice(0, 7), businessDay(now)],
  );
  await t.app.get(UsbService).refresh();
});
afterAll(async () => t.close());

describe("long operations", () => {
  it("a short one answers at once, as before", async () => {
    const res = await payments();
    expect(res.status).toBe(200);
    expect((res.body as ReportDto).code).toBe("payments");
  });

  it("a long report: the same one asked again is the same work; the result is there at the end", async () => {
    const reports = t.app.get(ReportsService);
    const real = reports.run.bind(reports);
    let runs = 0;
    hold();
    reports.run = async (...args) => {
      runs++;
      await gate;
      return real(...args);
    };
    tasks.answerWithinMs = 150;
    try {
      const first = await payments();
      expect(first.status).toBe(200);
      const id = taskOf(first);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      // Pressed again: joined. Another language: another report. Somebody else: their own.
      expect(taskOf(await payments())).toBe(id);
      expect(runs).toBe(1);
      const french = taskOf(await payments({ language: "fr" }));
      expect(french).not.toBe(id);
      const emp = await createEmployee(t, manager, "reader");
      const user = (await t.call("GET", `/api/users/${emp}`, { token: manager })).body as { version: number };
      await t.call("PUT", `/api/users/${emp}/permissions`, { token: manager, body: { version: user.version, permissions: ["reports.view", "payments.view"] } });
      expect(taskOf(await payments({}, (await t.login("reader", "secret1")).accessToken))).not.toBe(id);
      expect(runs).toBe(3);
      expect(taskOf(await ask(id))).toBe(id);
      open();
      const done = await ask(id);
      expect(done.status).toBe(200);
      expect((done.body as ReportDto).code).toBe("payments");
      // The answer got lost on the way: still there a little later.
      expect((await ask(id)).status).toBe(200);
      expect((await ask(french)).status).toBe(200);
    } finally {
      open();
      reports.run = real;
      tasks.answerWithinMs = 15_000;
    }
  });

  it("the error of a long operation reaches the computer with its code", async () => {
    const reports = t.app.get(ReportsService);
    const real = reports.run.bind(reports);
    hold();
    reports.run = async () => {
      await gate;
      throw new ApiException("NOT_FOUND");
    };
    tasks.answerWithinMs = 100;
    try {
      const id = taskOf(await payments());
      open();
      const res = await ask(id);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("NOT_FOUND");
    } finally {
      open();
      reports.run = real;
      tasks.answerWithinMs = 15_000;
    }
  });

  it("a second backup while one is at work is refused, then the first one gives its result, even during a restore", async () => {
    const service = t.app.get(BackupsService);
    const real = service.takeManual.bind(service);
    hold();
    service.takeManual = async (...args) => {
      await gate;
      return real(...args);
    };
    tasks.answerWithinMs = 100;
    try {
      const id = taskOf(await t.call("POST", "/api/backups", { token: manager }));
      const again = await t.call("POST", "/api/backups", { token: manager });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("BACKUP_BUSY");
      tasks.answerWithinMs = 15_000;
      open();
      const done = (await ask(id)).body as BackupsDto;
      expect(done.files.some((f) => f.kind === "manual")).toBe(true);
      // Everything else answers RESTORING then; the computer that restores still learns the result.
      (service as unknown as { restoringNow: boolean }).restoringNow = true;
      expect((await t.call("GET", "/api/clients", { token: manager })).body.code).toBe("RESTORING");
      expect((await ask(id)).status).toBe(200);
    } finally {
      open();
      (service as unknown as { restoringNow: boolean }).restoringNow = false;
      service.takeManual = real;
      tasks.answerWithinMs = 15_000;
    }
  });

  it("an unknown id (the server restarted): a clear code", async () => {
    const res = await ask("11111111-1111-4111-8111-111111111111");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("TASK_UNKNOWN");
  });
});

describe("USB keys and external disks (owner decision 01/01/2027)", () => {
  const found = {
    usb: ["E:", "F:"],
    way: "storage",
    problem: "",
    system: "C:",
    list: [
      { DeviceID: "C:", VolumeName: "Windows", FreeSpace: 9e9, DriveType: 3 },
      { DeviceID: "D:", VolumeName: "Data", FreeSpace: 9e9, DriveType: 3 },
      { DeviceID: "E:", VolumeName: "Disque externe", FreeSpace: 5e11, DriveType: 3 },
      { DeviceID: "F:", VolumeName: null, FreeSpace: 4e9, DriveType: 2 },
      { DeviceID: "G:", VolumeName: null, FreeSpace: null, DriveType: 2 },
    ],
  };

  it("keys and USB disks are listed, never the disks inside the computer, nor an empty card reader", () => {
    expect(usbDrives(found)).toEqual([
      { drive: "E:", label: "Disque externe", freeBytes: 5e11 },
      { drive: "F:", label: "", freeBytes: 4e9 },
    ]);
  });

  it("Windows itself on a USB disk is never offered; without an answer about the disks, the keys stay", () => {
    expect(usbDrives({ ...found, usb: ["C:"] }).map((d) => d.drive)).toEqual(["F:"]);
    expect(usbDrives({ ...found, usb: [], way: "" }).map((d) => d.drive)).toEqual(["F:"]);
  });
});
