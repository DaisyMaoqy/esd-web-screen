/** 接口路径集中管理，禁止在组件里硬编码 URL 片段 */
export const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api/v1';

export const EP = {
  snapshot: '/snapshot',
  points: '/points',
  pointDetail: (id: string) => `/points/${encodeURIComponent(id)}/detail`,
  pointHistory: (id: string, from: string, to: string, limit?: number) =>
    `/points/${encodeURIComponent(id)}/history?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` +
    (limit ? `&limit=${limit}` : ''),
  overview: '/overview',
  readings: '/readings',
  offlineEvents: '/offline-events',
  fans: '/fans',
  fanConfigs: '/fans/configs',
  fanConfig: (id: string) => `/fans/${encodeURIComponent(id)}/config`,
  fanCommand: (id: string) => `/fans/${encodeURIComponent(id)}/command`,
  relayTest: (id: string) => `/fans/${encodeURIComponent(id)}/relay/test`,
  links: '/links',
  linksRestore: '/links/restore',
  linkTest: (id: string) => `/links/${encodeURIComponent(id)}/test`,
  commandAudits: '/fans/commands',
  config: '/config',
  paramsState: '/params/state',
  users: '/users',
  user: (id: string) => `/users/${encodeURIComponent(id)}`,
  userPassword: (id: string) => `/users/${encodeURIComponent(id)}/password`,
  events: '/events',
  login: '/auth/login',
  refresh: '/auth/refresh',
  logout: '/auth/logout',
  me: '/auth/me',
  stream: '/stream',
  health: '/health',
  ready: '/ready',
} as const;
