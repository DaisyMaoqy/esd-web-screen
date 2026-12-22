-- 历史采样：第三方 MQTT 不保存历史，本系统自己攒一份，供「历史回放」跨重启 / 跨天查询
CREATE TABLE IF NOT EXISTS sensor_history (
  id          BIGINT      NOT NULL AUTO_INCREMENT,
  point_id    VARCHAR(96) NOT NULL,
  ts          DATETIME(3) NOT NULL,
  v           DOUBLE      NOT NULL,
  level       TINYINT     NOT NULL DEFAULT 0,
  temperature DOUBLE      NULL,
  humidity    DOUBLE      NULL,
  PRIMARY KEY (id),
  KEY idx_history_point_ts (point_id, ts),
  KEY idx_history_ts (ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
