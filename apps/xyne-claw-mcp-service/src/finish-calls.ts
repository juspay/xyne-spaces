import type { Server } from "node:http";

/** Take no new connections, and wait for the calls in progress to be answered, at most `graceMs`. */
export async function finishCalls(server: Server, graceMs: number): Promise<void> {
  // A caller keeps its connection open after its answer; an idle one holds nothing up.
  const idle = setInterval(() => server.closeIdleConnections(), 250);
  await within(new Promise<void>((resolve) => server.close(() => resolve())), graceMs);
  clearInterval(idle);
}

/** Wait for `work`, at most `ms`. */
export async function within(work: Promise<unknown>, ms: number): Promise<void> {
  let limit: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise<void>((resolve) => (limit = setTimeout(resolve, ms)))]);
  clearTimeout(limit);
}
