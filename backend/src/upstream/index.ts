import { env } from '../config/env.js';
import { logger } from '../shared/logger.js';
import { HttpUpstreamClient } from './http.js';
import { MockUpstreamClient } from './mock.js';
import { MqttUpstreamClient } from './mqtt.js';
import type { UpstreamClient } from './UpstreamClient.js';

export function createUpstreamClient(): UpstreamClient {
  const c = env.UPSTREAM_MODE === 'http'
    ? new HttpUpstreamClient()
    : env.UPSTREAM_MODE === 'mqtt'
      ? new MqttUpstreamClient()
      : new MockUpstreamClient();
  logger.info('upstream_ready', { mode: c.name, intervalMs: env.UPSTREAM_POLL_INTERVAL_MS });
  return c;
}
export type { UpstreamClient } from './UpstreamClient.js';
