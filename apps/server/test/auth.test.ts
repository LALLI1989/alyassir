import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SystemService } from "../src/system/system.service";
import { CLIENT_HEADERS, MANAGER, createEmployee, ownerQuery, startApp, type TestApp } from "./harness";

let t: TestApp;
let managerToken: string;

beforeAll(async () => {
  t = await startApp();
});
// One account, one computer (05/12/2026): every sign-in of the manager below ends the previous one.
beforeEach(async () => {
  managerToken = (await t.login(MANAGER.username, MANAGER.password)).accessToken;
});
afterAll(async () => t.close());

describe("sign in", () => {
  it("works for the manager and returns all permissions and safe/bank visibility", async () => {
    const res = await t.login(MANAGER.username, MANAGER.password);
    expect(res.me.role).toBe("manager");
    expect(res.me.permissions).toHaveLength(40);
    expect(res.me.canSeeSafeAndBank).toBe(true);
    expect(res.accessTokenExpiresIn).toBe(15 * 60);
  });

  it("ignores letter case in the username", async () => {
    const res = await t.login("MaNaGeR", MANAGER.password);
    expect(res.me.username).toBe("manager");
  });

  it("gives the same answer for a wrong password and an unknown user", async () => {
    const wrong = await t.call("POST", "/api/auth/login", { body: { username: "manager", password: "nope-nope" } });
    const unknown = await t.call("POST", "/api/auth/login", { body: { username: "ghost", password: "nope-nope" } });
    expect(wrong).toMatchObject({ status: 401, body: { code: "INVALID_CREDENTIALS" } });
    expect(unknown).toMatchObject({ status: 401, body: { code: "INVALID_CREDENTIALS" } });
  });

  it("refuses an app too old for this server", async () => {
    // The apps from before the final version (01/01/2027).
    const old = await t.call("POST", "/api/auth/login", { body: MANAGER, headers: { "x-alyassir-client-version": "0.1.0" } });
    expect(old).toMatchObject({ status: 426, body: { code: "CLIENT_TOO_OLD" } });
    await ownerQuery(t.db, "UPDATE system_info SET min_client_version = '9.0.0'");
    t.app.get(SystemService).clearCache();
    try {
      const res = await t.call("POST", "/api/auth/login", { body: MANAGER });
      expect(res).toMatchObject({ status: 426, body: { code: "CLIENT_TOO_OLD" } });
    } finally {
      await ownerQuery(t.db, "UPDATE system_info SET min_client_version = '1.0.0'");
      t.app.get(SystemService).clearCache();
    }
  });

  it("requires the app version header to sign in", async () => {
    const res = await t.app.inject({ method: "POST", url: "/api/auth/login", payload: MANAGER });
    expect(res.statusCode).toBe(426);
  });
});

describe("lock after 5 wrong passwords (15 minutes)", () => {
  it("locks, refuses even the right password, and the manager can unlock", async () => {
    const id = await createEmployee(t, managerToken, "locky", "right-pass");
    for (let i = 1; i <= 4; i++) {
      const r = await t.call("POST", "/api/auth/login", { body: { username: "locky", password: "wrong" } });
      expect(r.body.code).toBe("INVALID_CREDENTIALS");
    }
    const fifth = await t.call("POST", "/api/auth/login", { body: { username: "locky", password: "wrong" } });
    expect(fifth).toMatchObject({ status: 403, body: { code: "ACCOUNT_LOCKED" } });
    const minutes = (Date.parse(fifth.body.lockedUntil as string) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);

    const right = await t.call("POST", "/api/auth/login", { body: { username: "locky", password: "right-pass" } });
    expect(right.body.code).toBe("ACCOUNT_LOCKED");

    const list = await t.call("GET", "/api/users", { token: managerToken });
    expect(list.body.find((u: { id: string }) => u.id === id).lockedUntil).not.toBeNull();

    const unlock = await t.call("POST", `/api/users/${id}/unlock`, { token: managerToken });
    expect(unlock.status).toBe(200);
    await t.login("locky", "right-pass");
  });

  it("unlocks by itself after 15 minutes", async () => {
    await createEmployee(t, managerToken, "waiter", "right-pass");
    for (let i = 0; i < 5; i++) await t.call("POST", "/api/auth/login", { body: { username: "waiter", password: "wrong" } });
    await ownerQuery(t.db, "UPDATE login_locks SET locked_until = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE username = 'waiter')");
    await t.login("waiter", "right-pass");
  });

  // Owner decision 01/01/2027: nobody can lock the manager out from another computer.
  it("counts per computer: wrong passwords on one computer never lock the account on another", async () => {
    const from = (remoteAddress: string, password: string, device = "PC-TEST") =>
      t.call("POST", "/api/auth/login", { body: { username: MANAGER.username, password }, remoteAddress, headers: { "x-alyassir-device": device } });
    for (let i = 1; i <= 4; i++) expect((await from("192.168.1.66", "wrong")).body.code).toBe("INVALID_CREDENTIALS");
    expect((await from("192.168.1.66", "wrong")).body.code).toBe("ACCOUNT_LOCKED");
    // Another name for the same computer changes nothing.
    expect((await from("192.168.1.66", MANAGER.password, "PC-OTHER")).body.code).toBe("ACCOUNT_LOCKED");
    const own = await from("192.168.1.10", MANAGER.password);
    expect(own.status).toBe(200);
    // A good sign-in here does not open the other computer.
    expect((await from("192.168.1.66", MANAGER.password)).body.code).toBe("ACCOUNT_LOCKED");
    const list = await t.call("GET", "/api/users", { token: own.body.accessToken });
    const me = list.body.find((u: { username: string }) => u.username === MANAGER.username);
    expect(me.lockedUntil).not.toBeNull();
    const unlocked = await t.call("POST", `/api/users/${me.id}/unlock`, { token: own.body.accessToken });
    expect(unlocked.body.lockedUntil).toBeNull();
    expect((await from("192.168.1.66", MANAGER.password)).status).toBe(200);
  });

  it("a signed-in computer learns every address of the server (01/01/2027)", async () => {
    const s = await t.login(MANAGER.username, MANAGER.password);
    expect((await t.call("GET", "/api/system/addresses")).status).toBe(401);
    const { status, body } = await t.call("GET", "/api/system/addresses", { token: s.accessToken });
    expect(status).toBe(200);
    expect(body.urls.length).toBeGreaterThan(0);
    for (const url of body.urls) expect(url).toMatch(/^https:\/\/[A-Za-z0-9.-]+:\d+$/);
  });

  it("records failed sign-ins and the lock in the audit log", async () => {
    const res = await t.call("GET", "/api/audit?action=auth.locked", { token: managerToken });
    expect(res.body.total).toBeGreaterThanOrEqual(2);
  });
});

describe("tokens and sessions", () => {
  it("refresh rotates the refresh token: the old one stops working", async () => {
    const first = await t.login(MANAGER.username, MANAGER.password);
    const r1 = await t.call("POST", "/api/auth/refresh", { body: { refreshToken: first.refreshToken } });
    expect(r1.status).toBe(200);
    const again = await t.call("POST", "/api/auth/refresh", { body: { refreshToken: first.refreshToken } });
    expect(again).toMatchObject({ status: 401, body: { code: "UNAUTHENTICATED" } });
    const me = await t.call("GET", "/api/me", { token: r1.body.accessToken });
    expect(me.status).toBe(200);
  });

  it("logout ends the session at once", async () => {
    const s = await t.login(MANAGER.username, MANAGER.password);
    expect((await t.call("POST", "/api/auth/logout", { token: s.accessToken })).status).toBe(204);
    expect((await t.call("GET", "/api/me", { token: s.accessToken })).body.code).toBe("UNAUTHENTICATED");
    expect((await t.call("POST", "/api/auth/refresh", { body: { refreshToken: s.refreshToken } })).status).toBe(401);
  });

  it("ends a session after the idle time set by the manager (60 minutes by default)", async () => {
    const s = await t.login(MANAGER.username, MANAGER.password);
    await ownerQuery(t.db, "UPDATE sessions SET last_activity_at = now() - interval '61 minutes' WHERE revoked_at IS NULL AND id = (SELECT id FROM sessions ORDER BY created_at DESC LIMIT 1)");
    const res = await t.call("GET", "/api/me", { token: s.accessToken });
    expect(res).toMatchObject({ status: 401, body: { code: "SESSION_EXPIRED" } });
    expect((await t.call("POST", "/api/auth/refresh", { body: { refreshToken: s.refreshToken } })).status).toBe(401);
  });

  it("background requests do not keep a session alive, real use does", async () => {
    const s = await t.login(MANAGER.username, MANAGER.password);
    const sid = (await ownerQuery(t.db, "SELECT id FROM sessions ORDER BY created_at DESC LIMIT 1")).rows[0]?.id;
    await ownerQuery(t.db, "UPDATE sessions SET last_activity_at = now() - interval '10 minutes' WHERE id = $1", [sid]);
    const background = { ...CLIENT_HEADERS, "x-alyassir-user-active": "0" };
    await t.call("GET", "/api/me", { token: s.accessToken, headers: background });
    let row = await ownerQuery(t.db, "SELECT extract(epoch FROM now() - last_activity_at) AS age FROM sessions WHERE id = $1", [sid]);
    expect(Number(row.rows[0]?.age)).toBeGreaterThan(500);
    await t.call("GET", "/api/me", { token: s.accessToken });
    row = await ownerQuery(t.db, "SELECT extract(epoch FROM now() - last_activity_at) AS age FROM sessions WHERE id = $1", [sid]);
    expect(Number(row.rows[0]?.age)).toBeLessThan(5);
  });

  it("refuses a forged token", async () => {
    const res = await t.call("GET", "/api/me", { token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad" });
    expect(res.body.code).toBe("UNAUTHENTICATED");
  });
});

describe("one account, one computer (owner decision 05/12/2026)", () => {
  it("signing in on a second computer ends the first one's session, which gets its own message", async () => {
    await createEmployee(t, managerToken, "twice", "secret1");
    const first = await t.login("twice", "secret1");
    const second = await t.call("POST", "/api/auth/login", { body: { username: "twice", password: "secret1" }, headers: { "x-alyassir-device": "PC-SECOND" } });
    expect(second.status).toBe(200);
    expect(await t.call("GET", "/api/me", { token: first.accessToken })).toMatchObject({ status: 401, body: { code: "SIGNED_IN_ELSEWHERE" } });
    expect(await t.call("POST", "/api/auth/refresh", { body: { refreshToken: first.refreshToken } })).toMatchObject({ status: 401, body: { code: "SIGNED_IN_ELSEWHERE" } });
    expect((await t.call("GET", "/api/me", { token: second.body.accessToken })).status).toBe(200);
    // Written in the audit log: which computer signed in, and which one was signed out.
    const row = await ownerQuery(t.db, "SELECT device, after FROM audit_log WHERE action = 'auth.login' AND user_id = $1 ORDER BY id DESC LIMIT 1", [second.body.me.id]);
    expect(row.rows[0]).toMatchObject({ device: "PC-SECOND", after: { device: "PC-SECOND", endedSessions: ["PC-TEST"] } });
    const ended = await ownerQuery(t.db, "SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL", [second.body.me.id]);
    expect(ended.rows[0]?.n).toBe(1);
  });

  it("holds for the manager too", async () => {
    const other = await t.login(MANAGER.username, MANAGER.password);
    expect(await t.call("GET", "/api/users", { token: managerToken })).toMatchObject({ status: 401, body: { code: "SIGNED_IN_ELSEWHERE" } });
    expect((await t.call("GET", "/api/users", { token: other.accessToken })).status).toBe(200);
  });

  it("a session ended for another reason keeps the plain code", async () => {
    const s = await t.login(MANAGER.username, MANAGER.password);
    await t.call("POST", "/api/auth/logout", { token: s.accessToken });
    expect((await t.call("GET", "/api/me", { token: s.accessToken })).body.code).toBe("UNAUTHENTICATED");
    expect((await t.call("POST", "/api/auth/refresh", { body: { refreshToken: s.refreshToken } })).body.code).toBe("UNAUTHENTICATED");
  });
});

describe("own password and language", () => {
  it("changes the password (current one required); the old password stops working", async () => {
    await createEmployee(t, managerToken, "pwuser", "first-pass");
    const a = await t.login("pwuser", "first-pass");
    const bad = await t.call("POST", "/api/me/password", { token: a.accessToken, body: { currentPassword: "nope", newPassword: "second-pass" } });
    expect(bad.body.code).toBe("WRONG_PASSWORD");
    const short = await t.call("POST", "/api/me/password", { token: a.accessToken, body: { currentPassword: "first-pass", newPassword: "12345" } });
    expect(short).toMatchObject({ status: 400, body: { code: "VALIDATION", fields: { newPassword: "password_too_short" } } });
    const ok = await t.call("POST", "/api/me/password", { token: a.accessToken, body: { currentPassword: "first-pass", newPassword: "second-pass" } });
    expect(ok.status).toBe(204);
    expect((await t.call("GET", "/api/me", { token: a.accessToken })).status).toBe(200);
    const old = await t.call("POST", "/api/auth/login", { body: { username: "pwuser", password: "first-pass" } });
    expect(old.body.code).toBe("INVALID_CREDENTIALS");
    await t.login("pwuser", "second-pass");
  });

  it("the manager's next password has at least 10 characters (01/01/2027); the one he has keeps working", async () => {
    await ownerQuery(t.db, "UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE username = 'pwuser') WHERE role = 'manager'");
    const s = await t.login(MANAGER.username, "second-pass");
    const change = (newPassword: string) => t.call("POST", "/api/me/password", { token: s.accessToken, body: { currentPassword: "second-pass", newPassword } });
    expect(await change("123456789")).toMatchObject({ status: 400, body: { code: "VALIDATION", fields: { newPassword: "manager_password_too_short" } } });
    expect((await change(MANAGER.password)).status).toBe(204);
    await t.login(MANAGER.username, MANAGER.password);
  });

  it("a new employee has no language until they choose one", async () => {
    await createEmployee(t, managerToken, "langy", "secret1");
    const s = await t.login("langy", "secret1");
    expect(s.me.language).toBeNull();
    expect((await t.call("PUT", "/api/me/language", { token: s.accessToken, body: { language: "fr" } })).status).toBe(204);
    expect((await t.call("GET", "/api/me", { token: s.accessToken })).body.language).toBe("fr");
  });
});
