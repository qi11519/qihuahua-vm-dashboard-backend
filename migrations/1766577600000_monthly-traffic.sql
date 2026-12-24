-- Up Migration
CREATE TABLE traffic_month (
  -- First day of the month, in Malaysia time.
  month date PRIMARY KEY,
  received_bytes double precision NOT NULL,
  sent_bytes double precision NOT NULL,
  counted_since timestamptz NOT NULL,
  -- The VM's own totals at the last reading. They restart at zero on reboot.
  booted_at timestamptz NOT NULL,
  counter_received double precision NOT NULL,
  counter_sent double precision NOT NULL
);

-- Down Migration
DROP TABLE traffic_month;
