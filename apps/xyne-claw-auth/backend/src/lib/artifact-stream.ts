import { prisma } from "../db.js";
import { onArtifacts } from "./panel-signals.js";

// A client's Xyne AI screen holds one SSE connection for its streaming runs: an
// artifact recorded in one of the runs' conversations is said down it, for the
// screen to fetch its list afresh.

const MAX_RUNS_PER_STREAM = 5;

export interface ArtifactStreamDeps {
  userId: string;
  runIds: ReadonlyArray<string>;
  write: (chunk: string) => void;
  heartbeatMs: number;
}

/** Serves an artifact stream until the returned function is called. */
export async function serveArtifactStream(deps: ArtifactStreamDeps): Promise<() => void> {
  let closed = false;
  const runIds = deps.runIds.slice(0, MAX_RUNS_PER_STREAM);
  const write = (chunk: string): void => {
    if (!closed) deps.write(chunk);
  };
  const stops: Array<() => void> = [];

  // The runs' conversations, for their artifacts: only the user's own. A run not
  // found yet — its row not visible the moment the stream opens — is looked up
  // again each beat; a conversation found late is said changed at once, for what
  // happened in it before.
  const found = new Set<string>();
  const conversations = new Set<string>();
  let ready = false;
  const watchConversations = async (): Promise<void> => {
    for (const runId of runIds) {
      if (found.has(runId) || closed) continue;
      const run = await prisma.agentRun
        .findUnique({ where: { sessionId: runId }, select: { userId: true, conversationId: true } })
        .catch(() => null);
      if (!run || closed) continue;
      found.add(runId);
      const conversationId = run.conversationId;
      if (run.userId !== deps.userId || !conversationId || conversations.has(conversationId)) continue;
      conversations.add(conversationId);
      const said = (): void => write(`event: artifacts\ndata: ${JSON.stringify({ conversationId })}\n\n`);
      stops.push(onArtifacts(conversationId, said));
      if (ready) said();
    }
  };

  await watchConversations();
  // `artifacts` tells the client this stream says when artifacts change.
  write(`event: ready\ndata: ${JSON.stringify({ artifacts: true })}\n\n`);
  ready = true;
  const heartbeat = setInterval(() => {
    if (closed) return;
    write(":ka\n\n");
    if (found.size < runIds.length) void watchConversations();
  }, deps.heartbeatMs);

  return () => {
    closed = true;
    clearInterval(heartbeat);
    for (const stop of stops) stop();
  };
}
