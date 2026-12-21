-- 003 用户与权限（MySQL 8.0 方言，本系统自有元数据；第三方托管的库中建表，不改动第三方业务数据）
-- 幂等可重复执行。工艺参数（全局阈值/风机阈值/链路点位）不落本库，统一走第三方接口或 DATA_DIR。

CREATE TABLE IF NOT EXISTS app_user (
  id             VARCHAR(64) PRIMARY KEY,
  username       VARCHAR(64) NOT NULL UNIQUE,
  password_hash  VARCHAR(255) NOT NULL,
  role           VARCHAR(16) NOT NULL DEFAULT 'viewer',
  enabled        TINYINT(1) NOT NULL DEFAULT 1,
  ver            INT NOT NULL DEFAULT 1,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_login_at  DATETIME(3) NULL,
  KEY idx_app_user_role (role, enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;