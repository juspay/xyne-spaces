import type { ToolDefinition } from "../types.js";
import { SANDBOX_CONFIG_SCHEMA } from "../sandbox/index.js";
import { redactSecrets } from "../sandbox/redact.js";
import { readOnlyGuard } from "../sandbox/tools.js";
import { composeVideo, currentSandbox } from "./composer.js";
import {
  StoryboardValidationError,
  type Storyboard,
  validateStoryboard,
} from "./storyboard.js";

const NARRATION = {
  type: "string",
  maxLength: 2_000,
  description:
    "What this scene explains. It is not spoken and not shown: its length sets how long the scene stays on screen " +
    "(about 2.5 words a second).",
} as const;

export const createVideoExplainer: ToolDefinition = {
  slug: "create-video-explainer",
  name: "Create Video Explainer",
  description:
    "Render an approved storyboard into a silent MP4 inside the current writable sandbox. " +
    "Scene kinds: title, diagram (mermaid), code, diff, bullets, and the animated kinds " +
    "manim (a Manim/Cairo Python scene) and d2 (an ordered list of D2 architecture board " +
    "snapshots faded into a progressive reveal). Every engine renders in this same sandbox — " +
    "no separate box — and needs no internet. The video has no sound and no captions: a scene's narration only " +
    "sets how long the scene stays, so what the viewer must know has to be on screen (bullets, diagram labels, " +
    "code). Don't promise a voice-over; if the user asks for one, say that videos are silent for now. " +
    "Outside /explainer command mode, show the storyboard and obtain approval " +
    "before calling this tool. A leading /explainer command already grants approval: render immediately, " +
    "without asking again. The tool attaches the MP4 directly; do not call sandbox-deliver-files afterward.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", maxLength: 200 },
      scenes: {
        type: "array",
        minItems: 1,
        maxItems: 12,
        items: {
          oneOf: [
            {
              type: "object",
              properties: {
                kind: { const: "title" },
                narration: NARRATION,
              },
              required: ["kind", "narration"],
            },
            {
              type: "object",
              properties: {
                kind: { const: "diagram" },
                mermaid: { type: "string" },
                narration: NARRATION,
              },
              required: ["kind", "mermaid", "narration"],
            },
            {
              type: "object",
              properties: {
                kind: { const: "code" },
                file: { type: "string" },
                highlight: {
                  type: "array",
                  items: { type: "integer", minimum: 1 },
                  minItems: 2,
                  maxItems: 2,
                },
                narration: NARRATION,
              },
              required: ["kind", "file", "highlight", "narration"],
            },
            {
              type: "object",
              properties: {
                kind: { const: "diff" },
                before: { type: "string" },
                after: { type: "string" },
                narration: NARRATION,
              },
              required: ["kind", "before", "after", "narration"],
            },
            {
              type: "object",
              properties: {
                kind: { const: "bullets" },
                items: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 12 },
                narration: NARRATION,
              },
              required: ["kind", "items", "narration"],
            },
            {
              type: "object",
              properties: {
                kind: { const: "manim" },
                source: {
                  type: "string",
                  description:
                    "A full Manim Community (Cairo renderer) Python script. Rendered at 1080p/30fps in this sandbox.",
                },
                scene: {
                  type: "string",
                  description: "The Scene subclass name to render (a valid Python identifier).",
                },
                narration: NARRATION,
              },
              required: ["kind", "source", "scene", "narration"],
            },
            {
              type: "object",
              properties: {
                kind: { const: "d2" },
                steps: {
                  type: "array",
                  items: { type: "string" },
                  minItems: 1,
                  maxItems: 8,
                  description:
                    "Ordered D2 board snapshots. Each is rendered offline and faded into the next as a progressive architecture reveal.",
                },
                narration: NARRATION,
              },
              required: ["kind", "steps", "narration"],
            },
          ],
        },
      },
    },
    required: ["title", "scenes"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    let storyboard: Storyboard;
    try {
      storyboard = validateStoryboard(params);
    } catch (error) {
      if (error instanceof StoryboardValidationError) {
        return JSON.stringify({ error: error.message });
      }
      return JSON.stringify({ error: "Invalid storyboard" });
    }
    const session = await currentSandbox(context);
    if (!session) {
      return JSON.stringify({
        error:
          "No writable sandbox session is active for this conversation. Run sandbox-create or sandbox-repo-setup with write:true, then retry.",
      });
    }
    const denied = readOnlyGuard(session, { run: true });
    if (denied) return JSON.stringify({ error: denied });
    try {
      const composition = await composeVideo(session, context, storyboard);
      const video = await session.files.read(composition.outputPath);
      const fileName = composition.outputPath.split("/").pop() ?? "explainer.mp4";
      return `[ATTACHMENT:${fileName}:video/mp4]\n${video.toString("base64")}`;
    } catch (error) {
      return JSON.stringify({
        error: error instanceof Error ? redactSecrets(error.message) : "Video composition failed",
      });
    }
  },
};
