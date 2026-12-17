import type { Request, Response, NextFunction } from 'express';
import type { ZodSchema } from 'zod';
import { badRequest } from '../errors/AppError.js';

/** 所有输入在边界处校验，绝不信任客户端数据 */
export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const r = schema.safeParse(req.body);
    if (!r.success) {
      next(badRequest('请求参数不合法', r.error.issues.map(i => ({ path: i.path.join('.'), message: i.message }))));
      return;
    }
    req.body = r.data;
    next();
  };
}

export function validateQuery<T>(schema: ZodSchema<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const r = schema.safeParse(req.query);
    if (!r.success) {
      next(badRequest('查询参数不合法', r.error.issues.map(i => ({ path: i.path.join('.'), message: i.message }))));
      return;
    }
    res_query(req, r.data);
    next();
  };
}

// Express 4 的 req.query 是 getter，直接覆盖会失败；挂到 locals 供控制器读取
function res_query(req: Request, data: unknown): void {
  Object.defineProperty(req, 'validatedQuery', { value: data, configurable: true, writable: true });
}

export function queryOf<T>(req: Request): T {
  return (req as Request & { validatedQuery?: T }).validatedQuery as T;
}
