-- Owner decision 28/12/2026 (SPEC 30): the server remembers the last time it saw, to notice a wrong
-- clock on the server computer (one row). The first value is the newest line of the audit log.
CREATE TABLE clock_watch (
  id            smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_seen_at  timestamptz,
  state         text NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'ok', 'back', 'jump', 'off')),
  doubt_since   timestamptz,
  confirmed_by  uuid REFERENCES users(id),
  confirmed_at  timestamptz
);
INSERT INTO clock_watch (id, last_seen_at) SELECT 1, max(at) FROM audit_log;

GRANT SELECT, UPDATE ON clock_watch TO alyassir_app;
