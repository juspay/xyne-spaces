import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

const { appRefOf } = await import("./conversation-artifacts.js");

describe("appRefOf", () => {
  it("reads the app a saved build landed on", () => {
    expect(appRefOf({ reactArtifact: { title: "Hi", appId: "app-1", versionId: "ver-1" } })).toEqual({
      appId: "app-1",
      versionId: "ver-1",
      title: "Hi",
    });
  });

  it("keeps the app when the version or title is missing", () => {
    expect(appRefOf({ reactArtifact: { appId: "app-1" } })).toEqual({ appId: "app-1", versionId: null, title: null });
  });

  it("ignores a manifest that was never saved to an app", () => {
    expect(appRefOf({ reactArtifact: { title: "Hi", newApp: true } })).toBeNull();
  });

  it("ignores files with no app manifest", () => {
    expect(appRefOf(null)).toBeNull();
    expect(appRefOf({ slideJson: [] })).toBeNull();
    expect(appRefOf({ reactArtifact: "app-1" })).toBeNull();
    expect(appRefOf({ reactArtifact: { appId: "  " } })).toBeNull();
  });
});
