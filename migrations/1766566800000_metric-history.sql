-- Up Migration
CREATE TABLE metric_sample (
  -- Start of the minute this row covers. Null means not measured.
  collected_at timestamptz PRIMARY KEY,
  cpu_percent double precision,
  memory_percent double precision,
  disk_percent double precision,
  received_bytes_per_second double precision,
  sent_bytes_per_second double precision
);

-- Down Migration
DROP TABLE metric_sample;
