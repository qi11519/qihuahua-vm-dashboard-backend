-- Up Migration
CREATE TABLE admin_action (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requested_at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  action text NOT NULL,
  target text NOT NULL,
  -- Null while it runs, or if the backend stopped before it finished.
  outcome text,
  finished_at timestamptz,
  ip inet,
  request_id uuid
);
CREATE INDEX admin_action_requested_at_idx ON admin_action (requested_at);

-- Down Migration
DROP TABLE admin_action;
