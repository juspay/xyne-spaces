import { beforeEach, describe, expect, it, vi } from "vitest";

const recordConversationArtifact = vi.fn();

vi.mock("./conversation-artifacts.js", () => ({
  recordConversationArtifact,
  normalizeExternalUrl: (url: string) => url,
  detectLinkProvider: () => "other",
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

const { recordThreadUploads } = await import("./conversation-artifact-signals.js");

describe("recordThreadUploads", () => {
  beforeEach(() => {
    recordConversationArtifact.mockReset();
    recordConversationArtifact.mockResolvedValue({ id: "row" });
  });

  it("records each shared file as a Spaces upload in the thread", async () => {
    const recorded = await recordThreadUploads({
      conversationId: "thread-1",
      userId: "u1",
      orgId: "org-1",
      uploads: [
        { attachmentId: "f1", fileName: "q4.pdf" },
        { attachmentId: "f2", fileName: "" },
      ],
    });

    expect(recorded).toBe(2);
    expect(recordConversationArtifact).toHaveBeenCalledWith({
      conversationId: "thread-1",
      createdByUserId: "u1",
      orgId: "org-1",
      kind: "UPLOAD",
      refService: "SPACES",
      refId: "f1",
      title: "q4.pdf",
      latestVersionRef: "f1",
    });
    expect(recordConversationArtifact.mock.calls[1]?.[0]).toMatchObject({ refId: "f2", title: "Attachment" });
  });

  it("skips files with no id", async () => {
    const recorded = await recordThreadUploads({
      conversationId: "thread-1",
      userId: "u1",
      orgId: null,
      uploads: [{ attachmentId: " ", fileName: "x.pdf" }],
    });
    expect(recorded).toBe(0);
    expect(recordConversationArtifact).not.toHaveBeenCalled();
  });

  it("records nothing without a conversation, a user or files", async () => {
    expect(await recordThreadUploads({ conversationId: "", userId: "u1", orgId: null, uploads: [{ attachmentId: "f1" }] })).toBe(0);
    expect(await recordThreadUploads({ conversationId: "t", userId: null, orgId: null, uploads: [{ attachmentId: "f1" }] })).toBe(0);
    expect(await recordThreadUploads({ conversationId: "t", userId: "u1", orgId: null, uploads: undefined })).toBe(0);
    expect(recordConversationArtifact).not.toHaveBeenCalled();
  });

  it("keeps going when one file fails to record", async () => {
    recordConversationArtifact.mockRejectedValueOnce(new Error("db down"));
    const recorded = await recordThreadUploads({
      conversationId: "thread-1",
      userId: "u1",
      orgId: null,
      uploads: [{ attachmentId: "f1" }, { attachmentId: "f2" }],
    });
    expect(recorded).toBe(1);
  });
});
