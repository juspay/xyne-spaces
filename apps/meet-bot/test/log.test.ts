import { expect, it, vi } from "vitest";
import { log } from "../src/log.js";

it("lets no field pass for the line's own time, level or event", () => {
  const write = vi.spyOn(console, "log").mockImplementation(() => undefined);
  log.info("sso_page", { sessionId: "s", event: "session_finished", level: "error", time: "never" });
  expect(JSON.parse(write.mock.calls[0]![0] as string)).toMatchObject({ sessionId: "s", event: "sso_page", level: "info", time: expect.stringMatching(/^20/) });
  write.mockRestore();
});
