import { randomUUID } from 'node:crypto';
import type { AppContext } from '../../shared/context.js';
import { env } from '../../config/env.js';
import { badRequest, conflict, notFound } from '../../errors/AppError.js';
import { logger } from '../../shared/logger.js';
import { hashPassword } from '../../shared/password.js';
import { staticPublicUsers } from '../auth/staticAuth.js';
import type { AppUser, PublicUser, UserRole } from '../../shared/types.js';

const publicOf = (u: AppUser): PublicUser => {
  const { passwordHash: _hash, ...rest } = u;
  return rest;
};

/** 用户管理：仅 admin 可调用（路由层守卫），所有写操作留结构化日志 */
export class UserService {
  constructor(private readonly ctx: AppContext) {}

  /** 静态账密模式下账号写死在代码里，这里只读展示，写操作明确拒绝 */
  private get staticMode(): boolean {
    return env.AUTH_MODE === 'static';
  }

  private assertWritable(action: string): void {
    if (!this.staticMode) return;
    throw conflict(
      `当前为静态账密模式（AUTH_MODE=static），账号固定为 admin / viewer，无法${action}；`
      + '需要在线管理账号时把 AUTH_MODE 改成 jwt 并接入数据库',
    );
  }

  async list(): Promise<PublicUser[]> {
    if (this.staticMode) return staticPublicUsers();
    return (await this.ctx.store.listUsers()).map(publicOf);
  }

  async create(input: { username: string; password: string; role: UserRole }): Promise<PublicUser> {
    this.assertWritable('新增账号');
    const username = input.username.trim();
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) {
      throw badRequest('用户名只能是 2~32 位字母/数字/下划线/点/短横线');
    }
    if (input.password.length < 8) throw badRequest('密码至少 8 位');
    if (await this.ctx.store.getUserByUsername(username)) throw conflict(`用户名「${username}」已存在`);
    const now = new Date().toISOString();
    const u: AppUser = {
      id: randomUUID(), username,
      passwordHash: await hashPassword(input.password),
      role: input.role, enabled: true, ver: 1,
      createdAt: now, lastLoginAt: null,
    };
    await this.ctx.store.insertUser(u);
    logger.info('user_created', { userId: u.id, username, role: u.role });
    return publicOf(u);
  }

  /** 修改角色 / 启停；禁止把自己降级或停用，且必须保留至少一个启用管理员 */
  async update(id: string, actorId: string, patch: { role?: UserRole; enabled?: boolean }): Promise<PublicUser> {
    this.assertWritable('修改账号');
    const u = await this.ctx.store.getUserById(id);
    if (!u) throw notFound('用户不存在');
    if (id === actorId && (patch.enabled === false || patch.role === 'viewer')) {
      throw badRequest('不能停用或降级当前登录账号，请由另一名管理员操作');
    }
    if ((patch.enabled === false || patch.role === 'viewer') && u.role === 'admin' && u.enabled) {
      await this.assertLastAdmin(id);
    }
    if (patch.role !== undefined) u.role = patch.role;
    if (patch.enabled !== undefined) u.enabled = patch.enabled;
    // 权限变更后旧 access token 立即失效，用户需重新登录
    u.ver += 1;
    await this.ctx.store.updateUser(u);
    logger.info('user_updated', { userId: id, role: u.role, enabled: u.enabled, ver: u.ver });
    return publicOf(u);
  }

  async setPassword(id: string, password: string): Promise<PublicUser> {
    this.assertWritable('重置口令');
    if (password.length < 8) throw badRequest('密码至少 8 位');
    const u = await this.ctx.store.getUserById(id);
    if (!u) throw notFound('用户不存在');
    u.passwordHash = await hashPassword(password);
    u.ver += 1;
    await this.ctx.store.updateUser(u);
    logger.info('user_password_reset', { userId: id, ver: u.ver });
    return publicOf(u);
  }

  async remove(id: string, actorId: string): Promise<{ deleted: boolean }> {
    this.assertWritable('删除账号');
    const u = await this.ctx.store.getUserById(id);
    if (!u) throw notFound('用户不存在');
    if (id === actorId) throw badRequest('不能删除当前登录账号');
    if (u.role === 'admin' && u.enabled) await this.assertLastAdmin(id);
    await this.ctx.store.deleteUser(id);
    logger.info('user_deleted', { userId: id, username: u.username });
    return { deleted: true };
  }

  private async assertLastAdmin(id: string): Promise<void> {
    const admins = (await this.ctx.store.listUsers()).filter(u => u.role === 'admin' && u.enabled);
    if (admins.length <= 1 && admins[0]?.id === id) {
      throw conflict('系统必须保留至少一名启用的管理员');
    }
  }
}
