/**
 * publish-app — open one of the user's apps to their whole workspace.
 *
 * Publishes the app's current HEAD: the version the user is looking at and the
 * one the agent last built or restored to. The published pin then stays put
 * while later updates move head, exactly as the dashboard's Publish button
 * behaves; publishing again is how a newer build reaches everyone else.
 *
 * A write tool, so the runtime asks the user first: publishing makes something
 * visible to every colleague in the workspace. claw-auth publishes on their
 * approval, for the app's owner only (lib/artifact-app-apply.ts).
 */

import type { ToolDefinition } from "../types.js";
import { REACT_ARTIFACT_CONFIG_SCHEMA } from "./tools.js";

export const publishArtifactAppTool: ToolDefinition = {
  slug: "publish-app",
  name: "Publish app",
  source: "custom:react-artifact",
  configSchema: REACT_ARTIFACT_CONFIG_SCHEMA,
  isWriteTool: true,
  description:
    "Publish one of the user's apps so everyone in their workspace can open it. Publishes the " +
    "app's current version; later updates do NOT reach viewers until it is published again.\n\n" +
    "Only call this when the user asks to publish or share the app. Only the app's owner can " +
    "publish it.",
  inputSchema: {
    type: "object",
    properties: {
      appId: {
        type: "string",
        description:
          "Id of the app to publish — from a create-app result, or given with an app the user attached.",
      },
    },
    required: ["appId"],
  },
  execute: async () =>
    "publish-app is an approval-gated write tool: the user will receive an Approve/Decline card. The app is only published after they approve.",
};
