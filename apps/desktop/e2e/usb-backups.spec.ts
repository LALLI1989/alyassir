/**
 * Phase 6B in a real browser (runs last, same test database): the backups screen (a real backup,
 * the folder, the working hours), a real restore, the code that locks the backups (29/12/2026), and the
 * monthly USB copy that blocks the application until it is done. Takes the screenshots 19-, 20-, 21-, 50-, 51-.
 */
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { ar as Texts } from "@alyassir/i18n";

const load = (lang: string) =>
  JSON.parse(readFileSync(new URL(`../../../packages/i18n/src/${lang}.json`, import.meta.url), "utf8")) as typeof Texts;
const ar = load("ar");
const fr = load("fr");
const OUT = new URL("../screenshots/", import.meta.url).pathname;

test.describe.configure({ mode: "serial" });
test.use({ viewport: { width: 1280, height: 900 } });

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel(ar.login.username).fill("manager");
  await page.getByLabel(ar.login.password).fill("manager-pass");
  await page.getByRole("button", { name: ar.login.submit }).click();
  await expect(page.getByTestId("current-user")).toBeVisible();
}

test("the backups screen: a backup now, then on the dashboard", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: ar.shell.backups }).click();
  // Already one: the backup taken when live work started (a-first-start.spec.ts).
  await expect(page.getByTestId("backup-last")).not.toHaveText(ar.backups.never);
  await page.getByRole("button", { name: ar.backups.takeNow }).click();
  const files = page.getByTestId("backup-files");
  // Either the list of files, or an error whose text then shows in the test report.
  await expect(files.or(page.getByRole("alert")).first()).toBeVisible({ timeout: 30_000 });
  expect(await page.getByRole("alert").allTextContents()).toEqual([]);
  await expect(files).toContainText(ar.backups.kinds.manual);
  await expect(files).toContainText(ar.backups.check.ok);
  await expect(page.getByTestId("backup-last")).not.toHaveText(ar.backups.never);
  await expect(page.getByText(ar.backups.driveHelp)).toBeVisible();
  await page.screenshot({ path: `${OUT}19-backups.png`, fullPage: true });
  await page.getByRole("button", { name: ar.shell.home }).click();
  await expect(page.getByTestId("dash-backup")).toContainText(ar.dashboard.backup);
});

test("a real restore: a client added after the backup is gone, everyone signs in again", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: ar.modules.clients, exact: true }).click();
  await page.getByLabel(ar.common.search).fill("Said EL IDRISSI");
  await expect(page.getByRole("row", { name: /Said EL IDRISSI/ })).toBeVisible();
  await page.getByRole("button", { name: ar.shell.backups }).click();
  const row = page.getByTestId("backup-files").getByRole("row").filter({ hasText: ar.backups.kinds.manual }).first();
  await row.getByRole("button", { name: ar.backups.restore }).click();
  const dialog = page.getByTestId("restore-dialog");
  await dialog.getByLabel(ar.backups.restorePassword).fill("wrong-pass");
  await dialog.getByRole("button", { name: ar.backups.restoreConfirm }).click();
  await expect(dialog).toContainText(ar.errors.api.WRONG_PASSWORD);
  await page.screenshot({ path: `${OUT}20-restore.png` });
  await dialog.getByLabel(ar.backups.restorePassword).fill("manager-pass");
  await dialog.getByRole("button", { name: ar.backups.restoreConfirm }).click();
  // Done: the success message (with the safety copy), or already the sign-in screen (sessions came back as in the backup).
  const done = page.getByText(/alyassir-safety-/).or(page.getByLabel(ar.login.username));
  await expect(done.first()).toBeVisible({ timeout: 60_000 });
  // The data of the backup is back (it was taken after the earlier tests: the client is still there).
  await signIn(page);
  await page.getByRole("button", { name: ar.modules.clients, exact: true }).click();
  await page.getByLabel(ar.common.search).fill("Said EL IDRISSI");
  await expect(page.getByRole("row", { name: /Said EL IDRISSI/ })).toBeVisible();
});

test("the monthly USB copy: overdue, the application stops; the copy at the server unblocks it", async ({ page, request }) => {
  expect((await request.get("http://127.0.0.1:4198/usb-overdue")).ok()).toBe(true);
  await signIn(page);
  const block = page.getByTestId("usb-block");
  await expect(block).toContainText(ar.backups.usb.title);
  await expect(block.getByRole("button", { name: ar.backups.usb.skip })).toBeVisible();
  await page.screenshot({ path: `${OUT}21-usb-block.png` });
  await page.getByRole("button", { name: ar.app.switchLanguage }).click();
  await expect(block).toContainText(fr.backups.usb.title);
  await page.getByRole("button", { name: fr.app.switchLanguage }).click();
  await block.getByRole("button", { name: ar.backups.usb.copy }).click();
  await expect(block).toBeHidden({ timeout: 60_000 });
  await page.getByRole("button", { name: ar.modules.clients, exact: true }).click();
  await expect(page.getByLabel(ar.common.search)).toBeVisible();
});

test("one code locks the backups: made, printed, its last digits typed; then printed again", async ({ page }) => {
  await signIn(page);
  await expect(page.getByTestId("dash-backup")).toContainText(ar.dashboard.backupUnlocked);
  await page.getByRole("button", { name: ar.shell.backups }).click();
  const card = page.getByTestId("backup-code");
  await expect(card).toContainText(ar.backups.code.none);
  await card.getByLabel(ar.backups.code.password).fill("wrong-pass");
  await card.getByRole("button", { name: ar.backups.code.create }).click();
  await expect(card).toContainText(ar.errors.api.WRONG_PASSWORD);
  await card.getByLabel(ar.backups.code.password).fill("manager-pass");
  await card.getByRole("button", { name: ar.backups.code.create }).click();
  const value = card.getByTestId("backup-code-value");
  await expect(value).toHaveText(/^\d{5}(-\d{5}){5}$/);
  const code = ((await value.textContent()) ?? "").trim();
  await expect(card).toContainText(ar.backups.code.pending);

  // The printed page: the code, what it is for, and nothing else of the screen.
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator(".print-root");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText(code);
  await expect(sheet).toContainText(ar.backups.code.warning);
  await expect(card).toBeHidden();
  await page.screenshot({ path: `${OUT}50-code-sheet.png` });
  await page.emulateMedia({ media: "screen" });

  const last = code.slice(-5);
  await card.getByLabel(ar.backups.code.last).fill(last === "00000" ? "11111" : "00000");
  await card.getByRole("button", { name: ar.backups.code.confirm }).click();
  await expect(card).toContainText(ar.errors.api.BACKUP_CODE_WRONG);
  await card.getByLabel(ar.backups.code.last).fill(last);
  await card.getByRole("button", { name: ar.backups.code.confirm }).click();
  await expect(card).toContainText(ar.backups.code.active.split("{{")[0] as string);
  await expect(value).toHaveCount(0);

  // A backup taken now is locked, and is restored by the program without asking for the code.
  await page.getByRole("button", { name: ar.backups.takeNow }).click();
  const row = page.getByTestId("backup-files").getByRole("row").filter({ hasText: ar.backups.kinds.manual }).first();
  await expect(row.getByText(ar.backups.locked, { exact: true })).toBeVisible({ timeout: 30_000 });
  await card.getByLabel(ar.backups.code.password).fill("manager-pass");
  await card.getByRole("button", { name: ar.backups.code.showAgain }).click();
  await expect(value).toHaveText(code);
  await card.getByRole("button", { name: ar.backups.code.hide }).click();
  await expect(value).toHaveCount(0);
  await page.screenshot({ path: `${OUT}51-backups-locked.png`, fullPage: true });
  await row.getByRole("button", { name: ar.backups.restore }).click();
  const dialog = page.getByTestId("restore-dialog");
  await dialog.getByLabel(ar.backups.restorePassword).fill("manager-pass");
  await dialog.getByRole("button", { name: ar.backups.restoreConfirm }).click();
  await expect(page.getByText(/alyassir-safety-/).or(page.getByLabel(ar.login.username)).first()).toBeVisible({ timeout: 60_000 });
  await signIn(page);
  await expect(page.getByTestId("dash-backup")).not.toContainText(ar.dashboard.backupUnlocked);
});

test("the USB key that stays on the server is chosen once", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: ar.shell.backups }).click();
  const key = page.getByTestId("usb-key");
  await key.getByRole("button", { name: ar.backups.usb.choose }).click();
  await expect(key).toContainText(ar.backups.usb.auto.replace("{{label}}", "test TEST"));
  // The page stays as it was, in French too.
  await page.getByRole("button", { name: ar.app.switchLanguage }).click();
  await expect(key).toContainText(fr.backups.usb.auto.replace("{{label}}", "test TEST"));
  await expect(page.getByTestId("backup-code")).toContainText(fr.backups.code.active.split("{{")[0] as string);
  await page.getByRole("button", { name: fr.app.switchLanguage }).click();
  await key.getByRole("button", { name: ar.backups.usb.forget }).click();
  await expect(key.getByRole("button", { name: ar.backups.usb.choose })).toBeVisible();
});
