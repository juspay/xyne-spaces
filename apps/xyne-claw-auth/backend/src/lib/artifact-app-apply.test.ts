import { beforeEach, describe, expect, it, vi } from "vitest";

type Version = { id: string; appId: string; versionNumber: number };
type App = { id: string; title: string; ownerUserId: string; isArchived: boolean; headVersionId: string | null; publishedVersionId: string | null; pendingVersionId?: string | null };

const state = vi.hoisted(() => ({ app: null as App | null, versions: [] as Version[] }));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: {
    artifactApp: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (state.app?.id === where.id ? state.app : null)),
      update: vi.fn(async ({ data }: { data: Partial<App> }) => {
        state.app = { ...state.app!, ...data };
        return state.app;
      }),
    },
    artifactAppVersion: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.versions.find((v) => v.id === where.id) ?? null),
      findFirst: vi.fn(async () => [...state.versions].sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null),
    },
  },
}));

const { applyArtifactAppAction, pinPublishVersion } = await import("./artifact-app-apply.js");

const APP_ID = "app-board-1";

beforeEach(() => {
  state.app = { id: APP_ID, title: "Board", ownerUserId: "owner", isArchived: false, headVersionId: "ver-2", publishedVersionId: null };
  state.versions = [
    { id: "ver-1", appId: APP_ID, versionNumber: 1 },
    { id: "ver-2", appId: APP_ID, versionNumber: 2 },
    { id: "ver-3", appId: APP_ID, versionNumber: 3 },
    { id: "other", appId: "another-app", versionNumber: 1 },
  ];
});

describe("pinning the version a publish approval names", () => {
  it("names the live version when the agent names none", async () => {
    expect(await pinPublishVersion({ appId: APP_ID }, "owner")).toEqual({
      ok: true,
      params: { appId: APP_ID, versionId: "ver-2", versionNumber: 2 },
    });
  });

  it("keeps a version of this app the agent named", async () => {
    expect(await pinPublishVersion({ appId: APP_ID, versionId: "ver-1" }, "owner")).toMatchObject({ ok: true, params: { versionId: "ver-1", versionNumber: 1 } });
  });

  it("refuses while a thread build waits to be accepted, unless an older version is named", async () => {
    state.app = { ...state.app!, pendingVersionId: "ver-3" };
    const unnamed = await pinPublishVersion({ appId: APP_ID }, "owner");
    expect(unnamed).toMatchObject({ ok: false });
    expect(unnamed.ok ? "" : unnamed.error).toContain("accept");
    expect(await pinPublishVersion({ appId: APP_ID, versionId: "ver-3" }, "owner")).toMatchObject({ ok: false });
    expect(await pinPublishVersion({ appId: APP_ID, versionId: "ver-1" }, "owner")).toMatchObject({ ok: true, params: { versionId: "ver-1" } });
  });

  it("publishes as usual once the waiting build is accepted", async () => {
    state.app = { ...state.app!, pendingVersionId: "ver-2" };
    expect(await pinPublishVersion({ appId: APP_ID }, "owner")).toMatchObject({ ok: true, params: { versionId: "ver-2" } });
  });

  it("refuses another app's version, and a non-owner", async () => {
    expect(await pinPublishVersion({ appId: APP_ID, versionId: "other" }, "owner")).toMatchObject({ ok: false });
    expect(await pinPublishVersion({ appId: APP_ID }, "someone-else")).toMatchObject({ ok: false });
  });
});

describe("applying an approved publish", () => {
  it("publishes exactly the approved version, even after the live one moved", async () => {
    const approved = await pinPublishVersion({ appId: APP_ID }, "owner");
    state.app = { ...state.app!, headVersionId: "ver-3" };
    const outcome = await applyArtifactAppAction("publish-app", approved.ok ? approved.params : {}, "owner");
    expect(outcome).toMatchObject({ ok: true });
    expect(state.app?.publishedVersionId).toBe("ver-2");
  });

  it("refuses an approval that names no version", async () => {
    expect(await applyArtifactAppAction("publish-app", { appId: APP_ID }, "owner")).toMatchObject({ ok: false });
    expect(state.app?.publishedVersionId).toBeNull();
  });

  it("refuses a version from another app", async () => {
    expect(await applyArtifactAppAction("publish-app", { appId: APP_ID, versionId: "other" }, "owner")).toMatchObject({ ok: false });
    expect(state.app?.publishedVersionId).toBeNull();
  });
});
