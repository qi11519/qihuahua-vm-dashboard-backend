-- Up Migration
-- One row at most: a new announcement replaces the old one.
CREATE TABLE announcement (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 200),
  style text NOT NULL CHECK (style IN ('info', 'warning')),
  posted_at timestamptz NOT NULL DEFAULT now(),
  -- Null means it stays until it is removed.
  expires_at timestamptz
);

-- Down Migration
DROP TABLE announcement;
