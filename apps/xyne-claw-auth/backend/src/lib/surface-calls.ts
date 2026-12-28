import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { runAs } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";
import {
  browserAccessForRun,
  callPagePanelTool,
  isPagePanelTool,
  pagePanelDeadlineMs,
  recordOpenUrlPage,
} from "./page-panel-calls.js";
import { deviceCapabilities, wakeDevice } from "./device-push.js";
import {
  OPEN_IN_PANEL_TOOL,
  SHOW_AGENT_THREADS_TOOL,
  WORKSPACE_PANEL_TOOL,
  controlThreadPanel,
  openInThreadPanel,
  setThreadAgentThreadsPreference,
} from "./panel-focus.js";

const log = createLogger("surface-calls");

export const SURFACE_TOOLS = new Set([
  "app-navigate",
  "app-describe",
  "app-snapshot",
  "app-click",
  "app-type",
  "app-screenshot",
]);

const READ_DEADLINE_MS = 6000;
const ACT_DEADLINE_MS = 12000;
const DEVICE_ONLINE_MS = 90_000;
const FOCUS_WINDOW_MS = 5 * 60 * 1000;
const RESULT_POLL_MS = 250;
const MAX_ARG_CHARS = 4000;

export interface SurfaceCallResult {
  ok: boolean;
  content: string;
  image?: { data: string; mimeType: string };
  unavailable?: boolean;
}

export function isSurfaceTool(toolName: string): boolean {
  return (
    SURFACE_TOOLS.has(toolName) ||
    isPagePanelTool(toolName) ||
    toolName === OPEN_IN_PANEL_TOOL ||
    toolName === SHOW_AGENT_THREADS_TOOL ||
    toolName === WORKSPACE_PANEL_TOOL
  );
}

function deadlineFor(toolName: string): number {
  return toolName === "app-click" || toolName === "app-type" ? ACT_DEADLINE_MS : READ_DEADLINE_MS;
}

interface DeviceRow {
  id: string;
  orgId: string;
  deviceName: string;
  lastSeenAt: Date | null;
  focusedAt: Date | null;
}

export function pickDevice(devices: DeviceRow[], now = Date.now()): {
  device: DeviceRow | null;
  reason: "focused" | "only" | "ambiguous" | "offline";
  online: DeviceRow[];
} {
  const online = devices.filter(
    (d) => d.lastSeenAt !== null && now - d.lastSeenAt.getTime() < DEVICE_ONLINE_MS,
  );
  if (online.length === 0) return { device: null, reason: "offline", online };

  const focused = online
    .filter((d) => d.focusedAt !== null && now - d.focusedAt.getTime() < FOCUS_WINDOW_MS)
    .sort((a, b) => (b.focusedAt as Date).getTime() - (a.focusedAt as Date).getTime());
  if (focused.length > 0) return { device: focused[0] as DeviceRow, reason: "focused", online };

  if (online.length === 1) return { device: online[0] as DeviceRow, reason: "only", online };
  return { device: null, reason: "ambiguous", online };
}

function tooBig(args: Record<string, unknown>): boolean {
  try {
    return JSON.stringify(args).length > MAX_ARG_CHARS;
  } catch {
    return true;
  }
}

export async function callSurfaceTool(input: {
  userId: string;
  sessionId?: string | null;
  toolName: string;
  args: Record<string, unknown>;
}): Promise<SurfaceCallResult> {
  const { userId, toolName, args } = input;

  if (!isSurfaceTool(toolName)) {
    return { ok: false, content: `Unknown app tool: ${toolName}` };
  }
  if (tooBig(args)) {
    return { ok: false, content: "Arguments are too large for an app tool." };
  }
  if (toolName === OPEN_IN_PANEL_TOOL) {
    return openInThreadPanel({ userId, sessionId: input.sessionId, args });
  }
  if (toolName === SHOW_AGENT_THREADS_TOOL) {
    return setThreadAgentThreadsPreference({ userId, sessionId: input.sessionId, args });
  }
  if (toolName === WORKSPACE_PANEL_TOOL) {
    return controlThreadPanel({ userId, sessionId: input.sessionId, args });
  }
  const browserTool = isPagePanelTool(toolName);
  const access = browserTool ? await browserAccessForRun(userId, input.sessionId) : null;
  if (browserTool && !access) {
    return {
      ok: false,
      unavailable: true,
      content: "Browser tools only reach the user's desktop app for their own Xyne AI screen or SDLC hub runs.",
    };
  }

  const devices = await prisma.localHarnessDevice.findMany({
    where: { userId, revokedAt: null },
    select: { id: true, orgId: true, deviceName: true, lastSeenAt: true, focusedAt: true },
  });

  const picked = pickDevice(devices);
  const pushable =
    access && picked.device
      ? (await deviceCapabilities(picked.device.id)).has(toolName === "open-url" ? "open-url" : "page-tools")
      : false;
  if (access && !pushable) {
    if (access.surface === "xyne-ai") {
      return callPagePanelTool({ userId, sessionId: input.sessionId, toolName, args });
    }
    return {
      ok: false,
      unavailable: true,
      content: "The user's Xyne desktop app is not connected with browser support, so the SDLC browser can't be reached.",
    };
  }
  if (!picked.device) {
    if (picked.reason === "ambiguous") {
      const names = picked.online.map((d) => d.deviceName).join(", ");
      return {
        ok: false,
        content:
          `Several Xyne apps are open (${names}) and none is in front. Ask the user which one to use, ` +
          `or ask them to click the window they mean.`,
      };
    }
    return {
      ok: false,
      content: "The Xyne desktop app is not open, so there is no window to read or drive.",
    };
  }

  if (access && toolName === "open-url" && access.surface === "xyne-ai") {
    const failure = await recordOpenUrlPage(access, args);
    if (failure) return { ok: false, content: failure };
  }

  const deadlineMs = access ? pagePanelDeadlineMs(toolName) : deadlineFor(toolName);
  const callArgs = access ? { ...args, xyneSurface: access.surface, xyneRunId: access.runId } : args;
  const call = await prisma.surfaceCall.create({
    data: {
      userId,
      orgId: picked.device.orgId,
      deviceId: picked.device.id,
      sessionId: input.sessionId ?? null,
      toolName,
      args: callArgs as object,
      expiresAt: new Date(Date.now() + deadlineMs),
    },
    select: { id: true },
  });
  void wakeDevice(picked.device.id);
  if (access) log.info(`[surface-calls] ${toolName} surface=${access.surface} device=${picked.device.id} run=${access.runId}`);

  const until = Date.now() + deadlineMs;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, RESULT_POLL_MS));
    const row = await prisma.surfaceCall.findUnique({
      where: { id: call.id },
      select: { status: true, ok: true, content: true, image: true },
    });
    if (!row) break;
    if (row.status === "DONE") {
      await prisma.surfaceCall.delete({ where: { id: call.id } }).catch(() => undefined);
      const image = row.image as { data?: unknown; mimeType?: unknown } | null;
      const valid =
        image && typeof image.data === "string" && typeof image.mimeType === "string"
          ? { data: image.data, mimeType: image.mimeType }
          : undefined;
      return {
        ok: row.ok === true,
        content: typeof row.content === "string" ? row.content : "",
        ...(valid ? { image: valid } : {}),
      };
    }
  }

  // The row is a mailbox (G4): its args and result live only until the call is answered or expires,
  // and rows other calls left behind go with it.
  await prisma.surfaceCall.deleteMany({ where: { OR: [{ id: call.id }, { expiresAt: { lt: new Date() } }] } }).catch(() => undefined);
  log.warn(`[surface-calls] ${toolName} expired device=${picked.device.id}`);
  return {
    ok: false,
    content: `The Xyne app on ${picked.device.deviceName} did not answer ${toolName} in time.`,
  };
}

/** The device side (local-harness bridge, by device token) acts as the device's owner, on their calls only. */
async function asDeviceOwner<T>(deviceId: string, fn: () => Promise<T>, none: T): Promise<T> {
  const device = await prisma.localHarnessDevice.findUnique({ where: { id: deviceId }, select: { userId: true, orgId: true } });
  if (!device) return none;
  return runAs(await userPrincipal(device.userId, device.orgId), fn);
}

export function nextSurfaceCall(deviceId: string): Promise<{
  id: string;
  toolName: string;
  args: Record<string, unknown>;
} | null> {
  return asDeviceOwner(deviceId, () => claimNext(deviceId), null);
}

/** A check whether a call waits for `device`: one read each time, as the device's owner. */
export function surfaceCallWaits(device: { id: string; userId: string; orgId: string }): () => Promise<boolean> {
  let owner: Awaited<ReturnType<typeof userPrincipal>> | undefined;
  return async () =>
    runAs((owner ??= await userPrincipal(device.userId, device.orgId)), async () =>
      (await prisma.surfaceCall.findFirst({ where: { deviceId: device.id, status: "PENDING", expiresAt: { gt: new Date() } }, select: { id: true } })) !== null);
}

async function claimNext(deviceId: string): Promise<{ id: string; toolName: string; args: Record<string, unknown> } | null> {
  const now = new Date();
  const row = await prisma.surfaceCall.findFirst({
    where: { deviceId, status: "PENDING", expiresAt: { gt: now } },
    orderBy: { createdAt: "asc" },
    select: { id: true, toolName: true, args: true },
  });
  if (!row) return null;

  const claimed = await prisma.surfaceCall.updateMany({
    where: { id: row.id, status: "PENDING" },
    data: { status: "CLAIMED", claimedAt: now },
  });
  if (claimed.count === 0) return null;

  return {
    id: row.id,
    toolName: row.toolName,
    args: (row.args ?? {}) as Record<string, unknown>,
  };
}

export function resolveSurfaceCall(
  deviceId: string,
  callId: string,
  result: SurfaceCallResult,
): Promise<boolean> {
  return asDeviceOwner(deviceId, () => storeResult(deviceId, callId, result), false);
}

async function storeResult(deviceId: string, callId: string, result: SurfaceCallResult): Promise<boolean> {
  const updated = await prisma.surfaceCall.updateMany({
    where: { id: callId, deviceId, status: "CLAIMED" },
    data: {
      status: "DONE",
      ok: result.ok,
      content: result.content.slice(0, 200_000),
      ...(result.image ? { image: result.image as object } : {}),
    },
  });
  return updated.count > 0;
}
