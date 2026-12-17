/** 类型化错误体系：客户端只看到规范化错误结构，绝不返回堆栈 */
export class AppError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (msg: string, details?: unknown) => new AppError(400, 'BAD_REQUEST', msg, details);
export const unauthorized = (msg = '未登录或令牌已失效') => new AppError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = '无权限执行该操作') => new AppError(403, 'FORBIDDEN', msg);
export const notFound = (msg = '资源不存在') => new AppError(404, 'NOT_FOUND', msg);
export const conflict = (msg: string) => new AppError(409, 'CONFLICT', msg);
export const upstreamError = (msg = '第三方接口调用失败') => new AppError(502, 'UPSTREAM_ERROR', msg);
