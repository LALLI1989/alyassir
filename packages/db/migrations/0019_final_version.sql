-- Owner decisions 01/01/2027 (SPEC 30): the final version, 1.0.0.

-- Every computer must carry it: an older desktop app gets a clear message at sign-in.
ALTER TABLE system_info ALTER COLUMN min_client_version SET DEFAULT '1.0.0';
UPDATE system_info SET min_client_version = '1.0.0';

-- Wrong passwords are counted for an account AND a computer (its network address): somebody who mistypes
-- on one computer never locks the account on the others. The old counters of "users" are not used any more.
CREATE TABLE login_locks (
  user_id          uuid NOT NULL REFERENCES users(id),
  ip               text NOT NULL,
  failed_attempts  integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until     timestamptz,
  device           text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, ip)
);
UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE failed_attempts <> 0 OR locked_until IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON login_locks TO alyassir_app;
