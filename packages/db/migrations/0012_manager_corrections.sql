-- Owner decision of 05/12/2026 (SPEC 30): the manager alone corrects anything, with a written reason.
-- Money is never rewritten: a correction reverses the wrong movement on its own date and writes the
-- right one on the right date, both marked with the correction they belong to. Additive only: an
-- installed server keeps its data.

-- ---------------------------------------------------------------- ledger: the mark of a correction
ALTER TABLE financial_transactions ADD COLUMN correction_id uuid;
CREATE INDEX financial_transactions_correction ON financial_transactions (correction_id) WHERE correction_id IS NOT NULL;

-- ---------------------------------------------------------------- certificates: date and insurer only, inside a correction
-- Certificates stay append-only. Inside a manager's correction (the transaction sets
-- alyassir.correction = 'on'), and only then, their date may follow the corrected start of the policy
-- and their insurer the corrected insurer. The number, the vehicle and the policy never change.
CREATE FUNCTION certificates_correction_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND current_setting('alyassir.correction', true) = 'on'
     AND NEW.id = OLD.id AND NEW.number = OLD.number AND NEW.number_normalized = OLD.number_normalized
     AND NEW.policy_id = OLD.policy_id AND NEW.period_id = OLD.period_id AND NEW.vehicle_id = OLD.vehicle_id
     AND NEW.reason = OLD.reason AND NEW.replaces_certificate_id IS NOT DISTINCT FROM OLD.replaces_certificate_id
     AND NEW.created_at = OLD.created_at AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'table % is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER certificates_no_update_delete ON certificates;
CREATE TRIGGER certificates_no_update_delete BEFORE UPDATE OR DELETE ON certificates
  FOR EACH ROW EXECUTE FUNCTION certificates_correction_only();

-- ---------------------------------------------------------------- application rights for corrections (no DELETE)
GRANT UPDATE (issued_on, insurer_id) ON certificates TO alyassir_app;
GRANT UPDATE (from_date) ON period_vehicles TO alyassir_app;
GRANT UPDATE (op_date) ON policy_operations TO alyassir_app;
GRANT UPDATE (client_id) ON refunds TO alyassir_app;
GRANT UPDATE (client_id, snapshot) ON receipts TO alyassir_app;

-- ---------------------------------------------------------------- payments: any method may be cancelled by a correction
-- Until now only a cash payment could be cancelled (0010). A correction cancels the wrong payment
-- whatever its method; the other statuses keep their rule (cash = collected, others never collected).
ALTER TABLE payments DROP CONSTRAINT payments_cash;
-- The payment cancelled by a correction and the one recorded in its place carry the correction's id.
ALTER TABLE payments ADD COLUMN correction_id uuid;
ALTER TABLE payments ADD CONSTRAINT payments_cash CHECK (status = 'cancelled' OR (method = 'cash') = (status = 'collected'));
