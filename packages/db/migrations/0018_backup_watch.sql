-- Owner decisions 29/12/2026 (SPEC 30): backups that look after themselves, looked at once a week, and
-- one 30-digit code that locks all of them. The code itself is never in the database.

-- Space of the agency's Google account, in GB (15 = the free account).
ALTER TABLE agency_settings
  ADD COLUMN drive_quota_gb integer NOT NULL DEFAULT 15 CHECK (drive_quota_gb BETWEEN 1 AND 100000);

-- What the manager saw at drive.google.com: the day of the newest backup there, and whether it was recent.
ALTER TABLE drive_watch
  ADD COLUMN seen_day date,
  ADD COLUMN seen_ok  boolean,
  ADD COLUMN seen_at  timestamptz;

-- One row: what the server remembers about its own checks.
CREATE TABLE backup_watch (
  id                smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- "Two weeks without looking" counts from here when the manager never looked.
  since             timestamptz NOT NULL DEFAULT now(),
  -- The backups are locked with the code since then (null: not yet).
  locked_since      timestamptz,
  -- The USB key that stays plugged in: its identity is written in a file on the key.
  usb_key_id        uuid,
  usb_key_label     text,
  usb_alert_day     date,
  -- Weekly test restore in a separate database: Monday of the last week it succeeded, and the last try.
  restore_ok_week   date,
  restore_at        timestamptz,
  restore_ok        boolean,
  restore_file      text,
  restore_error     text,
  -- Weekly report to the manager: Monday of the last week reported.
  report_week       date,
  space_alert_day   date
);
INSERT INTO backup_watch (id, report_week)
  VALUES (1, date_trunc('week', now() AT TIME ZONE 'Africa/Casablanca')::date);
GRANT SELECT, UPDATE ON backup_watch TO alyassir_app;

-- A copy the server made by itself has no user: done_by stays empty.
ALTER TABLE usb_backup_gates DROP CONSTRAINT usb_gates_done;
ALTER TABLE usb_backup_gates ADD CONSTRAINT usb_gates_done CHECK (done_by IS NULL OR done_at IS NOT NULL);
