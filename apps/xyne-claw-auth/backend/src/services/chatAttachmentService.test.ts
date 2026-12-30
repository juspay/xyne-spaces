import { beforeEach, describe, expect, it, vi } from "vitest";

const uploadFile = vi.fn(async () => undefined);
const create = vi.fn(async (data: { originalFilename: string; mimeType: string }) => ({
  id: `att-${data.originalFilename}`,
  originalFilename: data.originalFilename,
  mimeType: data.mimeType,
}));
const attachArtifactToApp = vi.fn();
const logged: unknown[] = [];

vi.mock("./storageService.js", () => ({ gcsService: { uploadFile } }));
vi.mock("../repositories/chatAttachmentRepository.js", () => ({ chatAttachmentRepository: { create } }));
vi.mock("../lib/artifact-app-session.js", () => ({ attachArtifactToApp }));
vi.mock("../acl/principal.js", () => ({
  currentPrincipal: () => ({ kind: "user", userId: "user-1", ids: ["user-1"], orgId: "org-1" }),
  isPerson: () => true,
}));
vi.mock("../logger.js", () => {
  const put = (...args: unknown[]) => void logged.push(...args);
  return { createLogger: () => ({ error: put, warn: put, info: put, debug: put }) };
});

const { persistBase64ChatAttachments } = await import("./chatAttachmentService.js");

const payload = Buffer.from(JSON.stringify({ title: "Hi" })).toString("base64");
const manifest = { title: "Hi", entry: "/index.tsx", newApp: true };

function savedMetadata(): unknown {
  const [data] = create.mock.calls[0] as unknown as [Record<string, unknown>];
  return data["metadata"];
}

describe("persistBase64ChatAttachments", () => {
  beforeEach(() => {
    uploadFile.mockClear();
    create.mockClear();
    attachArtifactToApp.mockReset();
    logged.length = 0;
  });

  it("logs a file it could not store by message and position, without its name", async () => {
    uploadFile.mockRejectedValueOnce(Object.assign(new Error("cannot write"), { code: 503 }));
    const files = [{ fileName: "salary-review.pdf", mimeType: "application/pdf", data: "aGk=", size: 2 }];
    await expect(persistBase64ChatAttachments("msg-1", "user-1", files as never)).resolves.toEqual([]);
    const text = JSON.stringify(logged);
    expect(text).toContain("attachment 0 of message msg-1: Error (503)");
    expect(text).not.toContain("salary-review");
  });

  it("keeps the app manifest and stamps the app it was saved to", async () => {
    attachArtifactToApp.mockResolvedValue({ appId: "app-1", versionId: "ver-1", versionNumber: 1 });

    await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [{ fileName: "artifact.json", mimeType: "application/json", data: payload, metadata: { reactArtifact: manifest } }],
      { conversationId: "thread-1" },
    );

    expect(attachArtifactToApp).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "thread-1", userId: "user-1", target: manifest }),
    );
    expect(savedMetadata()).toEqual({
      reactArtifact: { ...manifest, appId: "app-1", versionId: "ver-1", versionNumber: 1 },
    });
  });

  it("returns the app build a saved artifact became", async () => {
    attachArtifactToApp.mockResolvedValue({ appId: "app-1", versionId: "ver-1", versionNumber: 1 });

    const [saved] = await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [{ fileName: "artifact.json", mimeType: "application/json", data: payload, metadata: { reactArtifact: manifest } }],
      { conversationId: "thread-1" },
    );

    expect(saved?.app).toEqual({ appId: "app-1", versionId: "ver-1", versionNumber: 1, title: "Hi" });
  });

  it("returns no app build when the artifact did not become an app", async () => {
    attachArtifactToApp.mockResolvedValue(null);

    const [saved] = await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [{ fileName: "artifact.json", mimeType: "application/json", data: payload, metadata: { reactArtifact: manifest } }],
      { conversationId: "thread-1" },
    );

    expect(saved?.app).toBeUndefined();
  });

  it("keeps the manifest unstamped when the app cannot be saved", async () => {
    attachArtifactToApp.mockResolvedValue(null);

    await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [{ fileName: "artifact.json", mimeType: "application/json", data: payload, metadata: { reactArtifact: manifest } }],
      { conversationId: "thread-1" },
    );

    expect(savedMetadata()).toEqual({ reactArtifact: manifest });
  });

  it("drops app ids the agent wrote itself when the server refuses the build", async () => {
    attachArtifactToApp.mockResolvedValue(null);
    const forged = { ...manifest, appId: "someone-elses-app", versionId: "their-ver", versionNumber: 3, pending: true };

    const [saved] = await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [{ fileName: "artifact.json", mimeType: "application/json", data: payload, metadata: { reactArtifact: forged } }],
      { conversationId: "thread-1" },
    );

    expect(saved?.app).toBeUndefined();
    expect(savedMetadata()).toEqual({ reactArtifact: manifest });
  });

  it("takes the app build from the server, not from what the agent wrote", async () => {
    attachArtifactToApp.mockResolvedValue({ appId: "app-1", versionId: "ver-2", versionNumber: 2 });
    const claimed = { ...manifest, appId: "app-9", versionId: "ver-9", versionNumber: 9 };

    const [saved] = await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [{ fileName: "artifact.json", mimeType: "application/json", data: payload, metadata: { reactArtifact: claimed } }],
      { conversationId: "thread-1" },
    );

    expect(saved?.app).toEqual({ appId: "app-1", versionId: "ver-2", versionNumber: 2, title: "Hi" });
  });

  it("does not save an app when no conversation context is given", async () => {
    await persistBase64ChatAttachments("msg-1", "user-1", [
      { fileName: "artifact.json", mimeType: "application/json", data: payload, metadata: { reactArtifact: manifest } },
    ]);

    expect(attachArtifactToApp).not.toHaveBeenCalled();
    expect(savedMetadata()).toEqual({ reactArtifact: manifest });
  });

  it("stores no metadata for a plain file", async () => {
    await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [{ fileName: "notes.txt", mimeType: "text/plain", data: payload }],
      { conversationId: "thread-1" },
    );

    expect(attachArtifactToApp).not.toHaveBeenCalled();
    expect(savedMetadata()).toBeUndefined();
  });

  it("ignores metadata that is not an object", async () => {
    await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [{ fileName: "notes.txt", mimeType: "text/plain", data: payload, metadata: [] as unknown as Record<string, unknown> }],
      { conversationId: "thread-1" },
    );

    expect(savedMetadata()).toBeUndefined();
  });

  it("still saves the next file when one fails", async () => {
    attachArtifactToApp.mockRejectedValueOnce(new Error("boom"));

    const saved = await persistBase64ChatAttachments(
      "msg-1",
      "user-1",
      [
        { fileName: "artifact.json", mimeType: "application/json", data: payload, metadata: { reactArtifact: manifest } },
        { fileName: "notes.txt", mimeType: "text/plain", data: payload },
      ],
      { conversationId: "thread-1" },
    );

    expect(saved.map((row) => row.originalFilename)).toEqual(["notes.txt"]);
  });
});
