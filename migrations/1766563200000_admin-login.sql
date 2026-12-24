-- Up Migration
CREATE TABLE admin_account (
  -- Only one administrator can ever exist.
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  username text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_session (
  -- SHA-256 of the cookie value, so a leaked table cannot be used to log in.
  token_hash bytea PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX admin_session_expires_at_idx ON admin_session (expires_at);

CREATE TABLE auth_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  event text NOT NULL CHECK (event IN (
    'login_succeeded', 'login_failed', 'logout', 'admin_created', 'password_reset'
  )),
  ip inet,
  request_id uuid
);
CREATE INDEX auth_event_occurred_at_idx ON auth_event (occurred_at);

-- Down Migration
DROP TABLE auth_event;
DROP TABLE admin_session;
DROP TABLE admin_account;
