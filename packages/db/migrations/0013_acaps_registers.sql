-- Owner decision of 05/12/2026 (SPEC 30): the two ACAPS registers in "Reports". Additive only: an
-- installed server keeps its data.

-- ---------------------------------------------------------------- the commission rate of a type
-- In basis points (1 250 = 12.5 %), optional. Used by the production register alone: no profit
-- report and no insurer debts (SPEC 2 still holds otherwise).
ALTER TABLE insurance_types ADD COLUMN commission_rate_bp integer
  CHECK (commission_rate_bp IS NULL OR commission_rate_bp BETWEEN 0 AND 10000);

-- ---------------------------------------------------------------- what the claims register needs
-- The settled amount stays "compensated_cents".
ALTER TABLE claims ADD COLUMN beneficiary text NOT NULL DEFAULT '' CHECK (length(beneficiary) <= 150);
ALTER TABLE claims ADD COLUMN settlement_reference text NOT NULL DEFAULT '' CHECK (length(settlement_reference) <= 60);
ALTER TABLE claims ADD COLUMN settlement_date date;
ALTER TABLE claims ADD COLUMN recourse_cents bigint CHECK (recourse_cents IS NULL OR recourse_cents >= 0);
