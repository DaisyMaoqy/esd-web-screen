import type { Response } from 'express';

export interface ApiEnvelope<T> {
  code: number;          // 0 = 成功，非 0 = 业务错误码
  message: string;
  data: T;
  requestId: string;
}

export interface ApiErrorBody {
  error: { code: string; message: string; requestId: string; details?: unknown };
}

export function ok<T>(res: Response, data: T, message = 'ok'): void {
  const body: ApiEnvelope<T> = { code: 0, message, data, requestId: res.locals.requestId };
  res.status(200).json(body);
}

export function created<T>(res: Response, data: T): void {
  const body: ApiEnvelope<T> = { code: 0, message: 'created', data, requestId: res.locals.requestId };
  res.status(201).json(body);
}

export function errorBody(res: Response, code: string, message: string, details?: unknown): ApiErrorBody {
  return { error: { code, message, requestId: res.locals.requestId, ...(details ? { details } : {}) } };
}
