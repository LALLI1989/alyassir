-- Owner decision of 10/12/2026 (SPEC 14.8, 19, 30): the agency's e-mail address and its ICE
-- ("identifiant commun de l'entreprise", 15 digits) join its header on receipts, printed reports
-- and Excel files. Both optional: an empty value is shown nowhere. Additive only: an installed
-- server keeps its data. The grants of 0001 (SELECT, UPDATE on the table) cover the new columns.

ALTER TABLE agency_settings
  ADD COLUMN email text NOT NULL DEFAULT '' CHECK (length(email) <= 150),
  ADD COLUMN ice text NOT NULL DEFAULT '' CHECK (ice = '' OR ice ~ '^[0-9]{15}$');
