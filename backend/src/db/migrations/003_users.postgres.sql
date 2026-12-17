-- 003 用户与权限（本系统自有元数据；第三方托管的库中建表，不改动第三方业务数据）
-- 幂等可重复执行。工艺参数（全局阈值/风机阈值/链路点位）不落本地库，统一走第三方接口。

CREATE TABLE IF NOT EXISTS app_user (
  id             TEXT PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin','viewer')),
  enabled        BOOLEAN NOT NULL DEFAULT TRUE,
  ver            INTEGER NOT NULL DEFAULT 1,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_app_user_role ON app_user (role, enabled);
