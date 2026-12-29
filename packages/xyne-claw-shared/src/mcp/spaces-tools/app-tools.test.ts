import { describe, expect, it } from "vitest";
import { withCallEnv } from "../call-env.js";
import { callAppTool, appToolsList } from "./app-tools.js";
import { tools as spacesTools } from "./xyne-spaces-tools.js";

describe("xyne-spaces-app-tools-server", () => {
  it("hides userOnly tools from the listing and rejects calls to them", async () => {
    // The server always runs in app mode; a listed userOnly tool could only 401.
    const listed = new Set(appToolsList().map((t) => t.name));
    expect(listed.has("user-send-message")).toBe(false);
    expect(listed.has("apps-send-message")).toBe(true);
    expect(await callAppTool("user-send-message", {})).toMatchObject({ isError: true });
  });

  it("sends to a channel named by a plain id only", async () => {
    const env = { XYNE_SPACES_APP_TOKEN: "t", XYNE_SPACES_URL: "http://spaces.test" };
    for (const targetChannelId of ["../openDm?x=", "c1/leave", ".."]) {
      const result = await withCallEnv(env, () => callAppTool("apps-send-message", { content: "hi", targetChannelId }));
      expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("must be a channel ID") }] });
    }
  });

  it("marks the tools whose handlers require a human session as userOnly", () => {
    const userOnly = spacesTools.filter((t) => t.userOnly).map((t) => t.name).sort();
    expect(userOnly).toEqual([
      // The workflow tools stay out of the bot's server: /api/workflows-v2/claw refuses an app that is not a Claw agent.
      ...spacesTools.map((t) => t.name).filter((n) => /^spaces-(workflows-|workflow-(?!stats$)|flow-)/.test(n)),
      ...["agents", "create", "get", "run", "runs", "schema", "submit", "update", "validate", "variables", "versions", "webhook", "webhook-issue"].map(
        (t) => `spaces-automation-${t}`,
      ),
      // Sends as the desk on a human's behalf through a user-session-only
      // Spaces route, so an automation run cannot reach it.
      "spaces-send-ticket-email",
      "spaces-update-bulk-tickets",
      "spaces-update-ticket",
      "spaces-upload-to-kb",
      "user-send-message",
    ].sort());
  });

  it("keeps every appHandler-bearing tool available in app mode", () => {
    for (const t of spacesTools.filter((t) => t.appHandler)) {
      expect(t.userOnly).toBeUndefined();
    }
  });
});
