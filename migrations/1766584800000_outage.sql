-- Up Migration
CREATE TABLE outage (
  target text NOT NULL,
  started_at timestamptz NOT NULL,
  -- Null while it is still down.
  ended_at timestamptz,
  cause text NOT NULL,
  PRIMARY KEY (target, started_at)
);

-- One row: when this backend was last alive. Gaps in it are the backend's outages.
CREATE TABLE backend_heartbeat (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  recorded_since timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz NOT NULL,
  -- Changes with every new version.
  build text NOT NULL,
  stopped_cleanly boolean NOT NULL DEFAULT false
);

-- Down Migration
DROP TABLE backend_heartbeat;
DROP TABLE outage;
