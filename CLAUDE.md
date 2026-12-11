# Alyassir — Insurance Agency Management (desktop app)

The product owner is NOT a programmer. Explain results in simple Arabic, no unnecessary jargon.
The single source of truth for business rules is `docs/SPEC.md`. Read the relevant section before touching any feature.

## Working rules (strict)
1. Do ONE phase at a time. When it is finished, STOP and wait for the owner's explicit approval.
2. Do NOT add features, roles, financial rules or technologies that are not in `docs/SPEC.md`. If something seems needed, propose it and wait.
3. If the spec is ambiguous or contradictory, STOP and ask. Never guess financial or permission rules.
4. Before each phase: show a short plan and wait for approval. Use plan mode.
5. At the end of each phase give: what was done, how to run, how to test manually (simple Arabic, with numeric examples), automated test results, open assumptions.
6. Commit small and often with clear messages. Never commit secrets.

## Stack (fixed, see docs/SPEC.md section 3)
pnpm + Turborepo monorepo. Desktop: Tauri 2 + React + TypeScript strict + Tailwind + shadcn/ui. Server: NestJS on Fastify. DB: PostgreSQL 16 + Drizzle (SQL migrations). Realtime: Socket.IO. i18n: i18next (ar RTL / fr LTR). Tests: Vitest on a real PostgreSQL, Playwright for UI. Installer: Inno Setup + WinSW.

## Architecture rules
- The desktop app NEVER talks to PostgreSQL. Only the server API.
- All financial logic, permissions and sensitive validation live in the server and in `packages/domain` (pure, no DB). The UI never computes money.
- Money = integer cents (bigint). No floats. Currency MAD only.
- Every financial operation runs in ONE DB transaction with row locks (fixed lock order) and an idempotency key.
- No hard deletes. Archive / cancel / reverse with trace. `audit_log` and `financial_transactions` are append-only (DB trigger).
- Every API route declares its permission; an automated test fails the build otherwise.
- Business day = Africa/Casablanca. Renewal/cancellation rules use dates, not hours.
- UI text only through i18n files (`packages/i18n`, ar/fr), terms from `docs/glossary.md` (SPEC section 29). Use logical CSS (ms-/me-/start/end), never left/right.
- Code and comments in English.

## Where we are
Phases 0 to 7 approved and merged (6A dashboard/reports, 6B backups/restore and 7 historical entry mode on 29/10/2026).
Phases 0-7 of `docs/SPEC.md` section 21 are done. Phase 8 (improvements after the review, SPEC 30): 8A and 8B approved and merged 30/10/2026; installer signing postponed. The project is complete; any new work needs a plan and the owner's approval first. Installer: GitHub Releases (`releases/latest/download/Alyassir-Setup.exe`). The repository is public (free CI minutes).
Review of 02/11/2026: problems found are shown by tests on branch `review/probe-tests`. High-severity fixes (statuses on the real day, server address, pending expenses, refund cap and old price) approved and merged 02/11/2026 (migration 0009). Medium and low items and the "another Moroccan" plate type (03/11/2026, migration 0010) approved and merged 03/11/2026. All items of the review are done. The owner uninstalled the program and will install it fresh after the fixes, for a test period.
Package of 03/12/2026 (branch `feat-responsible-remittance`, migration 0011, additive: the installed server is updated in place and keeps its data): the client who answers for a debt (follow-up only), and the month and policy periods a payment to an insurer covers (follow-up only, safe and bank viewers). See SPEC 30. Merged 03/12/2026 (release v0.1.0-578dd52).
Follow-up of 03/12/2026 (branch `feat-remittance-page`, no migration): a payment to an insurer starts from the policies, on the "settling with insurers" page of the accounts (insurer and month, this month only or with the earlier unpaid ones, tick, then pay and type the amount). It is the only way to pay an insurer. Merged 03/12/2026 (release v0.1.0-d2c2b64).
Search boxes of 04/12/2026 (branch `feat-search-lists`, no migration): debts, payments, reminders and account movements; one shared matcher in `apps/server/src/common/search.ts`.
Manager corrections of 05/12/2026 (branch `feat-manager-corrections`, migration 0012, additive): the manager alone corrects any record with a written reason (`apps/server/src/corrections/`, routes `/api/corrections/...`, windows in `apps/desktop/src/components/corrections.tsx`). Money is corrected on its own dates: the wrong movement reversed on its date and the right one written on its date, both carrying `correction_id` (run with `onDay` from `common/clock.ts`); a closed day touched by one needs review. Excel import abandoned.

ACAPS registers of 05/12/2026 (branch `feat-acaps-registers`, migration 0013, additive): reports `production_register` (one line per production act of `policy_operations`: new issue, renewal, avenant; collection date; the insurer payment covering the period; a commission column computed from `insurance_types.commission_rate_bp` or left empty, filter `commission`) and `claims_register` (annex 3; new claim fields `beneficiary`, `settlement_reference`, `settlement_date`, `recourse_cents`). Definitions in `apps/server/src/reports/definitions.ts`; the rate is edited in place in `screens/InsuranceSettings.tsx`.
One account, one computer, and several windows (05/12/2026, branch `feat-one-session-windows`, no migration): `AuthService.login` revokes the account's other sessions (`signed_in_elsewhere`, code `SIGNED_IN_ELSEWHERE`) and cuts their sockets (`RealtimeService.disconnectSessions`, room `session:<id>`). A right click on an element marked with `openAttr(page)` (`apps/desktop/src/lib/windows.tsx`) opens that page in another window (`#view=<page JSON>`); extra windows take the session with `adapter.resume()` (tokens stay once in Rust; the web adapter keeps them in localStorage) and close when it ends. The program is named «وكالتي» / Wakalati (icons in `src-tauri/icons`, installer `AppTitle`); folders, files and services keep the name Alyassir.
SMS from the agency phone (08/12/2026, branch `feat-sms`, migration 0014, additive): an Android phone running the open-source "SMS Gateway for Android" app (local server mode, agency Wi-Fi) sends SMS from the agency number; WhatsApp stays a link. `apps/server/src/followup/sms-gateway.ts` (HTTP client, Basic auth, 10 s timeout), `sms.service.ts` (manual send `POST /api/contacts/sms` with `clients.view`; manager-only `/api/sms` settings, test and list; state polling; daily automatic renewal and instalment reminders after go-live, one deterministic message id per reminder so a retry gets 409 and never sends twice, 200 a day, one manager alert a day when the phone does not answer), `sms-jobs.ts` (every minute). Templates are filled by `compose` in `contacts.service.ts`, shared with WhatsApp; new template `instalment`. `contact_logs.created_by` is null only for automatic SMS. Tests use a fake phone (`apps/server/test/fake-phone.ts`). SPEC 18.5.
SMS through the internet (09/12/2026, branch `feat-sms-cloud`, migration 0015, additive): `sms_settings.mode` chooses the agency Wi-Fi (`local`, default) or the app's public cloud server (`cloud`, `https://api.sms-gate.app/3rdparty/v1`, overridden in tests by `ALYASSIR_SMS_CLOUD_URL`), each with its own credentials; no encryption (owner choice). Both use `POST /messages` and `GET /messages/{id}`; cloud messages carry `ttl` 24 h. `sms_messages.channel` keeps the way each message went, and its state is polled that way. `SMS_CLOUD_UNREACHABLE` when the cloud does not answer; manager alerts `sms_cloud_unreachable` (daily sending) and `sms_phone_offline` (a cloud message not taken after an hour, `checkCloudOffline`), once a day each.
Agency header and three reports (10/12/2026, branch `feat-agency-header`, migration 0016, additive): `agency_settings.email` and `ice` (15 digits, optional). One header (`apps/desktop/src/components/agency.tsx`, `AgencyHeader`) on receipts (from the frozen snapshot: receipts issued before have no e-mail/ICE) and printed reports (from the settings); Excel files start with the same lines and the logo (`reports/excel.ts`, `agencyLines`). New reports `renewals` (renewed as in the reminders; `ReportDto.summary` gives the rate), `production_summary` (the `policies` report grouped by insurer and type, no commission: SPEC 2) and `client_statement` (filter `client`, required; paid/in collection/owed as `periodFacts`).
Owner decisions: `docs/SPEC.md` section 30.
Guides for the agency: `docs/user-guide.md` (daily use), `docs/trial-week-guide.md` (parallel trial week), `docs/emergency-guide.md` (one printed page).
All testing happens on GitHub (CI), never on the owner's computer.
