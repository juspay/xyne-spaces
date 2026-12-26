import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ uploadFile: vi.fn(), logged: [] as unknown[] }));
vi.mock("../logger.js", () => {
  const put = (...args: unknown[]) => void mocks.logged.push(...args);
  return { createLogger: () => ({ info: put, warn: put, error: put, debug: put }) };
});
vi.mock("./storageService.js", () => ({ gcsService: { uploadFile: mocks.uploadFile } }));
vi.mock("../repositories/chatAttachmentRepository.js", () => ({ chatAttachmentRepository: { create: vi.fn() } }));

import { runAs } from "../acl/principal.js";
import { persistBase64ChatAttachments } from "./chatAttachmentService.js";

describe("persistBase64ChatAttachments", () => {
  beforeEach(() => { mocks.logged.length = 0; });

  it("logs a file it could not store by message and position, without its name", async () => {
    mocks.uploadFile.mockImplementation(async (_buffer: Buffer, path: string) => { throw Object.assign(new Error(`cannot write ${path}`), { code: 503 }); });
    const files = [{ fileName: "salary-review.pdf", mimeType: "application/pdf", data: "aGk=", size: 2 }];
    const store = () => persistBase64ChatAttachments("msg-1", "user-1", files as never);
    await expect(runAs({ kind: "user", userId: "user-1", ids: ["user-1"], orgId: "org-1" }, store)).resolves.toEqual([]);
    const text = JSON.stringify(mocks.logged);
    expect(text).toContain("attachment 0 of message msg-1: Error (503)");
    expect(text).not.toContain("salary-review");
  });
});
