-- Owner decision of 08/12/2026 (SPEC 18.4, 30): short messages (SMS) sent by the agency's Android
-- phone (the "SMS Gateway for Android" app in its local server mode, on the agency's Wi-Fi), by hand
-- and, once live, every day for renewals and instalments. WhatsApp stays a wa.me link. Additive only:
-- an installed server keeps its data.

-- ---------------------------------------------------------------- the phone and the daily sending (one row)
CREATE TABLE sms_settings (
  id               smallint PRIMARY KEY CHECK (id = 1),
  -- Address of the phone on the Wi-Fi, as "http://192.168.1.50:8080"; empty: not set up.
  gateway_url      text NOT NULL DEFAULT '' CHECK (length(gateway_url) <= 200),
  username         text NOT NULL DEFAULT '' CHECK (length(username) <= 100),
  -- The phone app's own password (local network only); never sent back by the API.
  password         text NOT NULL DEFAULT '' CHECK (length(password) <= 200),
  auto_enabled     boolean NOT NULL DEFAULT false,
  auto_time        text NOT NULL DEFAULT '10:00' CHECK (auto_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  renewal_days     int NOT NULL DEFAULT 7 CHECK (renewal_days BETWEEN 1 AND 60),
  instalment_days  int NOT NULL DEFAULT 3 CHECK (instalment_days BETWEEN 0 AND 30),
  language         text NOT NULL DEFAULT 'ar' CHECK (language IN ('ar', 'fr')),
  -- The manager is told once a day that the phone does not answer.
  alert_day        date,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid REFERENCES users (id),
  version          int NOT NULL DEFAULT 1
);
INSERT INTO sms_settings (id) VALUES (1);

-- ---------------------------------------------------------------- the contact log knows SMS
-- An automatic SMS has no author; every other line keeps one.
ALTER TABLE contact_logs DROP CONSTRAINT contact_logs_kind_check;
ALTER TABLE contact_logs ADD CONSTRAINT contact_logs_kind_check
  CHECK (kind IN ('called', 'no_answer', 'promise', 'note', 'whatsapp', 'sms'));
ALTER TABLE contact_logs DROP CONSTRAINT contact_logs_whatsapp;
ALTER TABLE contact_logs ADD CONSTRAINT contact_logs_whatsapp
  CHECK ((kind IN ('whatsapp', 'sms')) = (template_code IS NOT NULL AND language IS NOT NULL));
ALTER TABLE contact_logs ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE contact_logs ADD CONSTRAINT contact_logs_author CHECK (created_by IS NOT NULL OR kind = 'sms');

-- ---------------------------------------------------------------- every SMS handed to the phone
-- Written once the phone took the message; its state follows what the phone says. Never deleted.
CREATE TABLE sms_messages (
  id             uuid PRIMARY KEY,
  -- Null for a test message from the settings.
  client_id      uuid REFERENCES clients (id),
  policy_id      uuid REFERENCES policies (id),
  contact_log_id uuid REFERENCES contact_logs (id),
  -- International form, "+2126…".
  phone          text NOT NULL CHECK (phone ~ '^\+[0-9]{8,15}$'),
  body           text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  parts          int NOT NULL CHECK (parts >= 1),
  template_code  text,
  language       text CHECK (language IN ('ar', 'fr')),
  origin         text NOT NULL CHECK (origin IN ('manual', 'auto', 'test')),
  -- One automatic reminder per renewal or instalment: "renewal:<period>", "instalment:<instalment>".
  auto_key       text UNIQUE,
  state          text NOT NULL CHECK (state IN ('pending', 'processed', 'sent', 'delivered', 'failed')),
  error          text CHECK (length(error) <= 500),
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES users (id),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_messages_auto CHECK ((origin = 'auto') = (auto_key IS NOT NULL)),
  CONSTRAINT sms_messages_author CHECK (origin = 'auto' OR created_by IS NOT NULL),
  CONSTRAINT sms_messages_client CHECK (origin = 'test' OR client_id IS NOT NULL)
);
CREATE INDEX sms_messages_recent ON sms_messages (created_at DESC);
CREATE INDEX sms_messages_open ON sms_messages (updated_at) WHERE state IN ('pending', 'processed', 'sent');
CREATE INDEX sms_messages_log ON sms_messages (contact_log_id) WHERE contact_log_id IS NOT NULL;
CREATE TRIGGER sms_messages_no_delete BEFORE DELETE ON sms_messages FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------- the instalment template (SMS and WhatsApp)
INSERT INTO whatsapp_templates (code, body_ar, body_fr) VALUES
  ('instalment',
   'السلام عليكم {client}، نذكّركم بأن قسط بوليصتكم رقم {policy} بمبلغ {amount} يحلّ يوم {due_date}. شكرًا لكم.',
   'Bonjour {client}, l''échéance de {amount} de votre police n° {policy} est due le {due_date}. Merci.');

-- ---------------------------------------------------------------- application rights (no DELETE)
GRANT SELECT, UPDATE ON sms_settings TO alyassir_app;
GRANT SELECT, INSERT ON sms_messages TO alyassir_app;
GRANT UPDATE (state, error, updated_at) ON sms_messages TO alyassir_app;
