import type { AppContext } from '../../shared/context.js';
import { badRequest } from '../../errors/AppError.js';
import type { GlobalConfig } from '../../shared/types.js';

/** 全局阈值/声音配置的权威源是第三方参数接口，本系统库不落工艺参数 */
export class ConfigService {
  constructor(private readonly ctx: AppContext) {}

  async get(): Promise<GlobalConfig> { return (await this.ctx.params.get()).global; }

  async save(c: GlobalConfig): Promise<GlobalConfig> {
    const { level1, level2, level3 } = c.levels;
    if (!(level1 > 0 && level1 < level2 && level2 < level3 && level3 <= 3000)) {
      throw badRequest('全局阈值必须满足 0 < 一级 < 二级 < 三级 ≤ 3000');
    }
    const doc = await this.ctx.params.write(p => ({ ...p, global: c }));
    // 立即用新阈值重算一次快照，配置生效无需等待下一轮
    await this.ctx.snapshotService.refresh();
    return doc.global;
  }
}
