import type { Server } from "node:http";

/** Take no new connections, and wait for the calls in progress to be answered, at most `graceMs`. */
export async function finishCalls(server: Server, graceMs: number): Promise<void> {
  let limit: NodeJS.Timeout | undefined;
  // A caller keeps its connection open after its answer; an idle one holds nothing up.
  const idle = setInterval(() => server.closeIdleConnections(), 250);
  await Promise.race([
    new Promise<void>((resolve) => server.close(() => resolve())),
    new Promise<void>((resolve) => (limit = setTimeout(resolve, graceMs))),
  ]);
  clearInterval(idle);
  clearTimeout(limit);
}
