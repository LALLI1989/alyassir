-- Owner decision of 09/12/2026 (SPEC 18.5, 30): the manager chooses how the program reaches the
-- agency's phone: on the agency's Wi-Fi (the app's local server, as before) or through the internet
-- (the app's public cloud server), so the phone may be away from the agency. No encryption (owner
-- choice). Additive only: an installed server keeps its data and goes on with the Wi-Fi.

ALTER TABLE sms_settings
  ADD COLUMN mode text NOT NULL DEFAULT 'local' CHECK (mode IN ('local', 'cloud')),
  -- The cloud server's credentials, as the app shows them; never sent back by the API.
  ADD COLUMN cloud_username text NOT NULL DEFAULT '' CHECK (length(cloud_username) <= 100),
  ADD COLUMN cloud_password text NOT NULL DEFAULT '' CHECK (length(cloud_password) <= 200),
  -- The manager is told once a day that the phone did not take its messages (cloud).
  ADD COLUMN offline_alert_day date;

-- Each message remembers the way it went, so its state is asked the same way.
ALTER TABLE sms_messages
  ADD COLUMN channel text NOT NULL DEFAULT 'local' CHECK (channel IN ('local', 'cloud'));
