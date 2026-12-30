import { beforeEach, describe, expect, it, vi } from "vitest";

type Version = { id: string; appId: string; versionNumber: number; contentHash: string };
type App = { id: string; workspaceId: string; ownerUserId: string; isArchived: boolean; icon: string | null; headVersionId: string | null; pendingVersionId: string | null };

const state = vi.hoisted(() => ({
  apps: new Map<string, App>(),
  versions: [] as Version[],
  hash: "hash-new",
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../services/storageService.js", () => ({ gcsService: { uploadFile: vi.fn(async () => undefined) } }));
vi.mock("./spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => "ws-1") }));
vi.mock("./conversation-access.js", () => ({ baseConversationId: (id: string | null | undefined) => id ?? undefined }));
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, createHash: () => ({ update: () => ({ digest: () => state.hash }) }) };
});
vi.mock("xyne-claw-shared/tools/react-artifact", () => ({
  buildReactArtifact: () => ({ payload: { title: "Board", files: [] }, manifest: { title: "Board" } }),
}));
vi.mock("../db.js", () => ({
  prisma: {
    artifactApp: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.apps.get(where.id) ?? null),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<App> }) => {
        const app = { ...state.apps.get(where.id)!, ...data };
        state.apps.set(where.id, app);
        return app;
      }),
    },
    artifactAppVersion: {
      findUnique: vi.fn(async ({ where }: { where: { appId_contentHash: { appId: string; contentHash: string } } }) =>
        state.versions.find((v) => v.appId === where.appId_contentHash.appId && v.contentHash === where.appId_contentHash.contentHash) ?? null,
      ),
      findFirst: vi.fn(async ({ where }: { where: { appId: string } }) =>
        state.versions.filter((v) => v.appId === where.appId).sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Omit<Version, "id"> }) => {
        const version = { ...data, id: `ver-${data.versionNumber}` };
        state.versions.push(version);
        return version;
      }),
    },
  },
}));

const { attachArtifactToApp } = await import("./artifact-app-session.js");

const THREAD = "3f1c2a7e-9b4d-4e8a-a1c2-5d6e7f8a9b0c";
const CHAT = "chat-3f1c2a7e-9b4d-4e8a-a1c2-5d6e7f8a9b0c";
const APP_ID = "app-board-1";

function build(conversationId: string) {
  return attachArtifactToApp({ conversationId, userId: "owner", payload: Buffer.from("{}"), target: { appId: APP_ID } });
}

beforeEach(() => {
  state.versions = [
    { id: "ver-1", appId: APP_ID, versionNumber: 1, contentHash: "hash-1" },
    { id: "ver-2", appId: APP_ID, versionNumber: 2, contentHash: "hash-2" },
  ];
  state.apps = new Map([[APP_ID, { id: APP_ID, workspaceId: "ws-1", ownerUserId: "owner", isArchived: false, icon: null, headVersionId: "ver-2", pendingVersionId: null }]]);
  state.hash = "hash-new";
});

describe("a build of an existing app", () => {
  it("from a thread is saved as a new version that waits for the owner", async () => {
    expect(await build(THREAD)).toMatchObject({ versionId: "ver-3", versionNumber: 3, pending: true });
    expect(state.apps.get(APP_ID)).toMatchObject({ headVersionId: "ver-2", pendingVersionId: "ver-3" });
  });

  it("from the owner's own chat goes live at once and clears a waiting build", async () => {
    state.apps.set(APP_ID, { ...state.apps.get(APP_ID)!, pendingVersionId: "ver-1" });
    expect(await build(CHAT)).toMatchObject({ versionId: "ver-3", pending: false });
    expect(state.apps.get(APP_ID)).toMatchObject({ headVersionId: "ver-3", pendingVersionId: null });
  });

  it("from a thread that repeats the live version waits for nothing", async () => {
    state.hash = "hash-2";
    expect(await build(THREAD)).toMatchObject({ versionId: "ver-2", pending: false });
    expect(state.apps.get(APP_ID)).toMatchObject({ headVersionId: "ver-2", pendingVersionId: null });
  });

  it("from a thread that repeats an older version waits on it without moving the live one", async () => {
    state.hash = "hash-1";
    expect(await build(THREAD)).toMatchObject({ versionId: "ver-1", pending: true });
    expect(state.apps.get(APP_ID)).toMatchObject({ headVersionId: "ver-2", pendingVersionId: "ver-1" });
  });

  it("aimed at someone else's app is not versioned", async () => {
    state.apps.set(APP_ID, { ...state.apps.get(APP_ID)!, ownerUserId: "someone-else" });
    expect(await build(THREAD)).toBeNull();
    expect(state.versions).toHaveLength(2);
  });
});
