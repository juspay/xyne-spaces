import { Router, type Request, type Response } from "express";
import { guard } from "../acl/guard.js";
import {
  OPEN_IN_PANEL_TOOL,
  SHOW_AGENT_THREADS_TOOL,
  WORKSPACE_PANEL_TOOL,
  controlThreadPanel,
  openInThreadPanel,
  setThreadAgentThreadsPreference,
  type OpenInPanelResult,
} from "../lib/panel-focus.js";

type PanelCall = (input: {
  userId: string;
  sessionId: string | null | undefined;
  args: Record<string, unknown>;
}) => Promise<OpenInPanelResult>;

function panelCall(toolName: string): PanelCall | null {
  switch (toolName) {
    case OPEN_IN_PANEL_TOOL:
      return openInThreadPanel;
    case SHOW_AGENT_THREADS_TOOL:
      return setThreadAgentThreadsPreference;
    case WORKSPACE_PANEL_TOOL:
      return controlThreadPanel;
    default:
      return null;
  }
}

const MAX_PARAM_CHARS = 4000;

const router = Router();

router.post("/call", guard({ who: ["run"] }), async (req: Request, res: Response) => {
  const body = req.body as { toolName?: unknown; params?: unknown } | null;
  const userId = req.session?.userId ?? "";
  const toolName = typeof body?.toolName === "string" ? body.toolName.trim() : "";
  const call = panelCall(toolName);
  if (!userId || !call) {
    res.status(400).json({ success: false, error: "Unknown panel tool" });
    return;
  }
  const params =
    body?.params && typeof body.params === "object" && !Array.isArray(body.params)
      ? (body.params as Record<string, unknown>)
      : {};
  if (JSON.stringify(params).length > MAX_PARAM_CHARS) {
    res.status(413).json({ success: false, error: "Panel tool arguments are too large" });
    return;
  }
  const result = await call({ userId, sessionId: req.session?.sessionId ?? null, args: params });
  res.json({ success: true, data: result });
});

export { router as panelInternalRouter };
