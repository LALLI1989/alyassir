-- Owner decisions 01/01/2027 (SPEC 30): the final version, daily work.

-- A failed SMS sent again by the manager's button: the new message says which one it replaces. Once each.
ALTER TABLE sms_messages ADD COLUMN resend_of uuid UNIQUE REFERENCES sms_messages (id);

-- 08 numbers are accepted in clients' files: those typed as +2128... are written the usual way (08...).
UPDATE clients SET phone = '0' || substr(phone, 5) WHERE phone ~ '^\+2128[0-9]{8}$';
