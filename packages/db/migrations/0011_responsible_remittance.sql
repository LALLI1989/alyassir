-- Owner decisions of 03/12/2026 (SPEC 30): the client who answers for a policy's debt, and the month
-- and policies a payment to an insurer covers. Both are for follow-up only: no amount is counted twice,
-- and nothing computes what the agency owes an insurer. Additive only: an installed server keeps its data.

-- ---------------------------------------------------------------- the client who answers for the debt
-- A client who brought a new client whose policy is not paid yet. The debt stays on that policy.
ALTER TABLE policies ADD COLUMN responsible_client_id uuid REFERENCES clients (id);
ALTER TABLE policies ADD CONSTRAINT policies_responsible_not_self CHECK (responsible_client_id IS NULL OR responsible_client_id <> client_id);
CREATE INDEX policies_responsible ON policies (responsible_client_id) WHERE responsible_client_id IS NOT NULL;

-- A WhatsApp reminder to that client, editable by the manager like the other templates.
INSERT INTO whatsapp_templates (code, body_ar, body_fr) VALUES
  ('responsible',
   'السلام عليكم {responsible}، نذكّركم بأن المبلغ المتبقي على بوليصة {client} رقم {policy} هو {remaining}. شكرًا لكم.',
   'Bonjour {responsible}, il reste {remaining} à régler sur la police n° {policy} de {client}. Merci.')
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------- payments to insurers: month and policies
-- The month a payment is for (first day of that month); a reverse movement repeats it.
ALTER TABLE insurer_payments ADD COLUMN covers_month date CHECK (covers_month IS NULL OR extract(day FROM covers_month) = 1);

-- The policy periods a payment covers (a renewal is a period of its own). Append-only: reversing the
-- payment frees its periods, and the trace stays.
CREATE TABLE insurer_payment_periods (
  insurer_payment_id uuid NOT NULL REFERENCES insurer_payments (id),
  period_id          uuid NOT NULL REFERENCES policy_periods (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (insurer_payment_id, period_id)
);
CREATE INDEX insurer_payment_periods_period ON insurer_payment_periods (period_id);
CREATE TRIGGER insurer_payment_periods_no_update_delete BEFORE UPDATE OR DELETE ON insurer_payment_periods
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER insurer_payment_periods_no_truncate BEFORE TRUNCATE ON insurer_payment_periods
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

GRANT SELECT, INSERT ON insurer_payment_periods TO alyassir_app;
