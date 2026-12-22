import { API_BASE, EP } from './endpoints.js';
import type {
  AcqConfigDoc, AcqConfigInput, AcqLink, ApiEnvelope, ApiError, FanConfig, FanConfigInput,
  GlobalConfig, ParamState, PointDetail, PointHistory, PublicUser, RelayConfig,
  RelayTestResult, ScreenSnapshot, UserRole, AlarmEvent, AlarmLevel, AlarmPage,
} from '../types/domain.js';

export class ApiClientError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 0) {
    super(message);
    this.name = 'ApiClientError';
  }
  get offline(): boolean { return this.code === 'OFFLINE'; }
}

/** 访问令牌只存内存，绝不进 localStorage / URL；刷新令牌由 httpOnly Cookie 承载 */
let accessToken: string | null = null;
let role: UserRole | null = null;
const listeners = new Set<(t: string | null, r: UserRole | null) => void>();
export const getAccessToken = (): string | null => accessToken;
export const getRole = (): UserRole | null => role;
export function onAuthChange(fn: (t: string | null, r: UserRole | null) => void): () => void {
  listeners.add(fn); return () => listeners.delete(fn);
}
function setToken(t: string | null, r: UserRole | null = null): void {
  accessToken = t;
  role = t ? r : null;
  listeners.forEach(fn => fn(t, role));
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function refreshAccess(): Promise<boolean> {
  try {
    const res = await fetch(API_BASE + EP.refresh, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) return false;
    const body = await res.json() as ApiEnvelope<{ accessToken: string; role?: UserRole }>;
    setToken(body.data.accessToken, body.data.role ?? null);
    return true;
  } catch { return false; }
}

interface Options { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; auth?: boolean }

/** 类型化 fetch 封装：401 自动刷新重试一次、4xx 不重试、5xx/网络最多 3 次 */
export async function request<T>(path: string, opt: Options = {}): Promise<T> {
  const method = opt.method ?? 'GET';
  let refreshed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opt.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opt.auth !== false && accessToken) headers.Authorization = `Bearer ${accessToken}`;
    let res: Response;
    try {
      res = await fetch(API_BASE + path, {
        method, headers, credentials: 'include',
        body: opt.body === undefined ? undefined : JSON.stringify(opt.body),
      });
    } catch {
      if (attempt < 2) { await sleep(200 * (attempt + 1)); continue; }
      throw new ApiClientError('OFFLINE', '网络不可用，请检查与服务器的连接', 0);
    }

    if (res.status === 401 && !refreshed && !path.startsWith('/auth/')) {
      refreshed = true;
      if (await refreshAccess()) { attempt = -1; continue; }
      setToken(null);
      throw new ApiClientError('UNAUTHORIZED', '登录已过期，请重新登录', 401);
    }
    if (res.status >= 500) {
      if (attempt < 2) { await sleep(200 * (attempt + 1)); continue; }
      throw new ApiClientError('SERVER_ERROR', '服务暂时不可用，请稍后再试', res.status);
    }
    if (!res.ok) {
      const e = await res.json().catch(() => null) as ApiError | null;
      throw new ApiClientError(e?.error?.code ?? 'HTTP_ERROR', e?.error?.message ?? `请求失败（HTTP ${res.status}）`, res.status);
    }
    const body = await res.json() as ApiEnvelope<T>;
    return body.data;
  }
  throw new ApiClientError('UNKNOWN', '请求失败');
}

/** 后端错误 → 用户可读文案 */
export function friendlyError(e: unknown): string {
  if (e instanceof ApiClientError) {
    if (e.offline) return '离线：无法连接服务器';
    if (e.code === 'UNAUTHORIZED') return '登录已过期，请重新登录后再控制风机';
    if (e.code === 'FORBIDDEN') return '仅管理员可执行此操作（普通用户为只读）';
    if (e.code === 'UPSTREAM_ERROR') return '第三方数据/参数接口暂不可用，请稍后重试';
    if (e.code === 'CONFLICT') return e.message;
    return e.message;
  }
  return '操作失败，请稍后重试';
}

/**
 * 首屏静默续期：访问令牌只存内存，刷新页面就没了；
 * 刷新令牌在 httpOnly Cookie 里（有效期 7 天，见后端 REFRESH_TTL_MS），
 * 所以页面加载时先拿 Cookie 换一次新的访问令牌，登录状态才不会一刷新就丢。
 * 返回是否恢复成功（用于「无需登录也能看」的只读展示，失败不弹错）。
 */
export async function bootstrapSession(): Promise<boolean> {
  if (accessToken) return true;
  return refreshAccess();
}

export const api = {
  getSnapshot: () => request<ScreenSnapshot>(EP.snapshot),
  /** 点位详情：实时监测（趋势为第三方快照的内存滚动缓存） */
  getPointDetail: (id: string) => request<PointDetail>(EP.pointDetail(id)),
  /** 点位详情：历史回放（转发第三方历史接口） */
  getPointHistory: (id: string, from: string, to: string, limit?: number) =>
    request<PointHistory>(EP.pointHistory(id, from, to, limit)),
  getFanConfigs: () => request<FanConfig[]>(EP.fanConfigs),
  getConfig: () => request<GlobalConfig>(EP.config),
  saveConfig: (c: GlobalConfig) => request<GlobalConfig>(EP.config, { method: 'PUT', body: c }),
  saveFanConfig: (id: string, c: FanConfigInput) => request<FanConfig>(EP.fanConfig(id), { method: 'PUT', body: c }),
  commandFan: (id: string, command: 'run' | 'stop') =>
    request<{ pointId: string; command: string; message: string }>(EP.fanCommand(id), { method: 'POST', body: { command } }),
  /** 测试连接：携带草稿配置做只读探测，不驱动设备、不改变状态 */
  testRelay: (id: string, relay?: RelayConfig) =>
    request<RelayTestResult>(EP.relayTest(id), { method: 'POST', body: relay ? { relay } : {} }),
  getLinks: () => request<AcqConfigDoc>(EP.links),
  /** 告警记录：按开始时间倒序，支持厂区 / 等级多选 / 状态 / 时间窗 + 分页（对齐桌面工具「报警记录」） */
  getAlarmEvents: (q: {
    area?: string; levels?: AlarmLevel[]; status?: 'active' | 'closed';
    from?: string; to?: string; page?: number; pageSize?: number;
  } = {}) => {
    const params = new URLSearchParams();
    if (q.area) params.set('area', q.area);
    if (q.levels?.length) params.set('levels', q.levels.join(','));
    if (q.status) params.set('status', q.status);
    if (q.from) params.set('from', q.from);
    if (q.to) params.set('to', q.to);
    if (q.page) params.set('page', String(q.page));
    if (q.pageSize) params.set('pageSize', String(q.pageSize));
    const qs = params.toString();
    return request<AlarmPage>(`${EP.events}${qs ? `?${qs}` : ''}`);
  },
  saveLinks: (c: AcqConfigInput) => request<AcqConfigDoc>(EP.links, { method: 'PUT', body: c }),
  restoreLinks: () => request<AcqConfigDoc>(EP.linksRestore, { method: 'POST' }),
  /** 链路「测试连接」：可带未保存的草稿，只读探测 */
  testLink: (id: string, link: AcqLink) => request<RelayTestResult>(EP.linkTest(id), { method: 'POST', body: { link } }),
  getParamState: () => request<ParamState>(EP.paramsState),
  getUsers: () => request<PublicUser[]>(EP.users),
  createUser: (u: { username: string; password: string; role: UserRole }) =>
    request<PublicUser>(EP.users, { method: 'POST', body: u }),
  updateUser: (id: string, patch: { role?: UserRole; enabled?: boolean }) =>
    request<PublicUser>(EP.user(id), { method: 'PATCH', body: patch }),
  resetUserPassword: (id: string, password: string) =>
    request<PublicUser>(EP.userPassword(id), { method: 'PUT', body: { password } }),
  deleteUser: (id: string) => request<{ deleted: boolean }>(EP.user(id), { method: 'DELETE' }),
  login: async (username: string, password: string) => {
    const d = await request<{ accessToken: string; username: string; role: UserRole }>(
      EP.login, { method: 'POST', body: { username, password }, auth: false });
    setToken(d.accessToken, d.role);
    return d;
  },
  logout: async () => {
    try { await request(EP.logout, { method: 'POST' }); } finally { setToken(null); }
  },
};
