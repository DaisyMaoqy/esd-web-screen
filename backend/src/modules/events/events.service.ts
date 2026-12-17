import type { AppContext } from '../../shared/context.js';
import type { AlarmQuery } from '../../db/store.js';

export class EventsService {
  constructor(private readonly ctx: AppContext) {}
  list(q: AlarmQuery) { return this.ctx.store.listAlarmEvents(q); }
}
