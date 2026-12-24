-- Up Migration
CREATE TABLE game_sample (
  game_id text NOT NULL,
  -- Start of the minute this row covers. Null means not measured.
  collected_at timestamptz NOT NULL,
  cpu_percent double precision,
  memory_bytes double precision,
  player_count double precision,
  PRIMARY KEY (game_id, collected_at)
);

-- Down Migration
DROP TABLE game_sample;
