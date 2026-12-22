-- 001 幂等初始化（MySQL 8.0 方言）：第三方只需给一个空库，服务启动自动建表
-- 幂等初始化：第三方 MySQL 只需给一个空库（或具备建库权限即自动建），服务启动自动建表
--   TEXT 主键      → VARCHAR(n)（MySQL 主键必须有长度）
--   JSONB          → JSON
--   BOOLEAN        → TINYINT(1)（读回时 1/0 转布尔）
--   TIMESTAMPTZ    → DATETIME(3)（连接统一按 UTC 写入、按 UTC 读出）
--   CREATE INDEX IF NOT EXISTS（MySQL 不支持）→ 建表内联 KEY

CREATE TABLE IF NOT EXISTS global_config (
  id          TINYINT PRIMARY KEY DEFAULT 1,
  levels      JSON NOT NULL,
  buzzer      JSON NOT NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 全局阈值种子行（MySQL 侧显式播种，避免首启读数空指针；与 store.ts 的 DEFAULT_GLOBAL_CONFIG 一致）
INSERT INTO global_config (id, levels, buzzer)
VALUES (1, '{"level1":200,"level2":600,"level3":1300}', '{"enabled":false,"lv1":true,"lv2":true,"lv3":true}')
ON DUPLICATE KEY UPDATE id = id;

CREATE TABLE IF NOT EXISTS fan_config (
  point_id           VARCHAR(64) PRIMARY KEY,
  enabled            TINYINT(1) NOT NULL DEFAULT 1,
  auto_mode          TINYINT(1) NOT NULL DEFAULT 0,
  start_threshold_v  INT NOT NULL,
  stop_threshold_v   INT NOT NULL,
  relay              JSON NOT NULL,
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS command_audit (
  id          VARCHAR(64) PRIMARY KEY,
  point_id    VARCHAR(64) NOT NULL,
  command     VARCHAR(16) NOT NULL,
  source      VARCHAR(16) NOT NULL,
  operator    VARCHAR(64) NOT NULL,
  result      VARCHAR(16) NOT NULL,
  message     VARCHAR(512) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_audit_created (created_at DESC)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS alarm_event (
  id          VARCHAR(64) PRIMARY KEY,
  point_id    VARCHAR(64) NOT NULL,
  area        VARCHAR(64) NOT NULL,
  level       TINYINT NOT NULL,
  peak_v      DOUBLE NOT NULL,
  start_time  DATETIME(3) NOT NULL,
  end_time    DATETIME(3) NULL,
  status      VARCHAR(16) NOT NULL DEFAULT 'active',
  KEY idx_alarm_start (start_time DESC),
  KEY idx_alarm_point_status (point_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS refresh_token (
  token_hash  CHAR(64) PRIMARY KEY,
  user_id     VARCHAR(64) NOT NULL,
  expires_at  DATETIME(3) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_refresh_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
