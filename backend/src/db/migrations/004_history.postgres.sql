-- 历史采样：第三方 MQTT 不保存历史，本系统自己攒一份，供「历史回放」跨重启 / 跨天查询
CREATE TABLE IF NOT EXISTS sensor_history (
  id          BIGSERIAL    PRIMARY KEY,
  point_id    VARCHAR(96)  NOT NULL,
  ts          TIMESTAMPTZ  NOT NULL,
  v           DOUBLE PRECISION NOT NULL,
  level       SMALLINT     NOT NULL DEFAULT 0,
  temperature DOUBLE PRECISION NULL,
  humidity    DOUBLE PRECISION NULL
);
CREATE INDEX IF NOT EXISTS idx_history_point_ts ON sensor_history (point_id, ts);
CREATE INDEX IF NOT EXISTS idx_history_ts ON sensor_history (ts);
