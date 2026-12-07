import type { RequestHandler } from 'express';

// HTTP socket closure does not imply handler completion (e.g. peer disconnect
// during an LLM/tool call). Track handler promises, not response events.
const pending = new Set<Promise<unknown>>();
export function trackHttpHandler<T extends RequestHandler<any, any, any, any>>(handler: T): T {
  const wrapped: RequestHandler = (req, res, next) => {
    const task = Promise.resolve(handler(req, res, next));
    pending.add(task);
    void task.finally(() => pending.delete(task)).catch(next);
  };
  return wrapped as T;
}
export async function drainHttpHandlers(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}
