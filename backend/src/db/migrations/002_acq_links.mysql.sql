-- 002 采集链路配置（MySQL 8.0 方言，字段与 002_acq_links.postgres.sql 一致）
-- 幂等可重复执行；整份保存使用事务，覆盖前把上一版写入 acq_backup

CREATE TABLE IF NOT EXISTS acq_link (
  link_id     VARCHAR(32) PRIMARY KEY,
  host        VARCHAR(128) NOT NULL,
  port        INT NOT NULL,
  interval_ms INT NOT NULL,
  timeout_ms  INT NOT NULL,
  retries     INT NOT NULL DEFAULT 1,
  protocol    VARCHAR(16) NOT NULL DEFAULT 'rtu',
  mock        TINYINT(1) NOT NULL DEFAULT 1,
  enabled     TINYINT(1) NOT NULL DEFAULT 0,
  slaves      JSON NOT NULL,
  sort_order  INT NOT NULL DEFAULT 0,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_acq_link_sort (sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS area_option (
  prefix     VARCHAR(32) PRIMARY KEY,
  name       VARCHAR(64) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS acq_meta (
  id         TINYINT PRIMARY KEY DEFAULT 1,
  version    INT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS acq_backup (
  id       TINYINT PRIMARY KEY DEFAULT 1,
  doc      JSON NOT NULL,
  saved_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO acq_meta (id, version) VALUES (1, 0) ON DUPLICATE KEY UPDATE id = id;