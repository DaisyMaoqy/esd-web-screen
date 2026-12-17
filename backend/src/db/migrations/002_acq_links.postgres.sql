-- 002 采集链路配置（与桌面工具 ESD-CONFIG/screen-config.json 字段兼容）
-- 幂等可重复执行；整份保存使用事务，覆盖前把上一版写入 acq_backup

CREATE TABLE IF NOT EXISTS acq_link (
  link_id     TEXT PRIMARY KEY,
  host        TEXT NOT NULL,
  port        INTEGER NOT NULL,
  interval_ms INTEGER NOT NULL,
  timeout_ms  INTEGER NOT NULL,
  retries     INTEGER NOT NULL DEFAULT 1,
  protocol    TEXT NOT NULL DEFAULT 'rtu',
  mock        BOOLEAN NOT NULL DEFAULT true,
  enabled     BOOLEAN NOT NULL DEFAULT false,
  slaves      JSONB NOT NULL DEFAULT '[]'::jsonb,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS area_option (
  prefix     TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS acq_meta (
  id         INTEGER PRIMARY KEY DEFAULT 1,
  version    INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS acq_backup (
  id       INTEGER PRIMARY KEY DEFAULT 1,
  doc      JSONB NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO acq_meta (id, version) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;
