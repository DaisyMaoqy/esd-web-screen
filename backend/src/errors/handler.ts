import type { Request, Response, NextFunction } from 'express';
import { AppError, notFound } from './AppError.js';
import { errorBody } from '../shared/response.js';
import { logger } from '../shared/logger.js';

export function notFoundHandler(_req: Request, res: Response): void {
  const err = notFound('接口不存在');
  res.status(404).json(errorBody(res, err.code, err.message));
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;
  if (err instanceof AppError) {
    res.status(err.httpStatus).json(errorBody(res, err.code, err.message, err.details));
    return;
  }
  // 未知错误：日志记详细，响应只给通用提示
  logger.error('unhandled_error', {
    requestId: res.locals.requestId,
    path: req.originalUrl,
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  res.status(500).json(errorBody(res, 'INTERNAL_ERROR', '服务内部错误，请联系管理员'));
}
