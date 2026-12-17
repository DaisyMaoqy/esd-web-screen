-- 幂等初始化：第三方 PostgreSQL 只需给一个空库，服务启动自动建表
CREATE TABLE IF NOT EXISTS global_config (
  id          SMALLINT PRIMARY KEY DEFAULT 1,
  levels      JSONB NOT NULL,
  buzzer      JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fan_config (
  point_id           TEXT PRIMARY KEY,
  enabled            BOOLEAN NOT NULL DEFAULT TRUE,
  auto_mode          BOOLEAN NOT NULL DEFAULT FALSE,
  start_threshold_v  INTEGER NOT NULL,
  stop_threshold_v   INTEGER NOT NULL,
  relay              JSONB NOT NULL,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS command_audit (
  id          TEXT PRIMARY KEY,
  point_id    TEXT NOT NULL,
  command     TEXT NOT NULL,
  source      TEXT NOT NULL,
  operator    TEXT NOT NULL,
  result      TEXT NOT NULL,
  message     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON command_audit (created_at DESC);

CREATE TABLE IF NOT EXISTS alarm_event (
  id          TEXT PRIMARY KEY,
  point_id    TEXT NOT NULL,
  area        TEXT NOT NULL,
  level       SMALLINT NOT NULL,
  peak_v      NUMERIC NOT NULL,
  start_time  TIMESTAMPTZ NOT NULL,
  end_time    TIMESTAMPTZ,
  status      TEXT NOT NULL DEFAULT 'active'
);
CREATE INDEX IF NOT EXISTS idx_alarm_start ON alarm_event (start_time DESC);

CREATE TABLE IF NOT EXISTS refresh_token (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
