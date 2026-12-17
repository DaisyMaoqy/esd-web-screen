import { env } from '../config/env.js';

type Level = 'debug' | 'info' | 'warn' | 'error';
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** 统一结构化 JSON 日志；禁止记录密码、令牌、隐私数据 */
export const logger = {
  log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
    if (order[level] < order[env.LOG_LEVEL]) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
    if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
  },
  debug: (e: string, f?: Record<string, unknown>) => logger.log('debug', e, f),
  info: (e: string, f?: Record<string, unknown>) => logger.log('info', e, f),
  warn: (e: string, f?: Record<string, unknown>) => logger.log('warn', e, f),
  error: (e: string, f?: Record<string, unknown>) => logger.log('error', e, f),
};
