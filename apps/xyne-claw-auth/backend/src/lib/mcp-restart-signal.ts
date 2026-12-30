import { redisService } from "../redis.js";
import { createLogger } from "../logger.js";
import { eventReader, sealEvent } from "./channel-events.js";
import { errMsg } from "./errors.js";
import { restartMcpServers, evictSessionLocal, MCP_EVICT_CHANNEL } from "../mcp/runner.js";

const log = createLogger("mcp-restart");

const CHANNEL = "sealed:claw:mcp:restart";

let subscribed = false;

export function startMcpRestartListener(): void {
  if (subscribed) return;
  subscribed = true;
  const readEvent = eventReader();
  const sub = redisService.getConnection().duplicate();
  sub
    .subscribe(CHANNEL, MCP_EVICT_CHANNEL)
    .then(() => log.info(`[mcp-restart] subscribed to ${CHANNEL}, ${MCP_EVICT_CHANNEL}`))
    .catch((err) => {
      sub.disconnect();
      subscribed = false;
      log.error(`[mcp-restart] subscribe failed: ${errMsg(err)}`);
    });
  sub.on("message", (channel: string, raw: string) => {
    const parsed = readEvent<{ userId?: string; serverType?: string; agentSlug?: string }>(channel, raw);
    if (!parsed) return;
    const { userId, serverType, agentSlug } = parsed;
    if (channel === MCP_EVICT_CHANNEL) {
      if (!userId || !serverType) return;
      evictSessionLocal(userId, serverType, agentSlug).catch((err) =>
        log.error(`[mcp-restart] evict failed: ${errMsg(err)}`),
      );
      return;
    }
    restartMcpServers(serverType).catch((err) => log.error(`[mcp-restart] restart failed: ${errMsg(err)}`));
  });
  sub.on("error", (err: Error) => log.error(`[mcp-restart] subscriber error: ${err.message}`));
}

export async function broadcastMcpRestart(serverType?: string): Promise<number> {
  return redisService.getConnection().publish(CHANNEL, sealEvent(CHANNEL, serverType ? { serverType } : {}));
}
