import { afterEach, expect, it, vi } from "vitest";
import { logger } from "../../logger.js";
import { readFile } from "./onedrive.js";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../mcp/outbound.js", async (original) => ({ ...(await original<typeof import("../../mcp/outbound.js")>()), providerFetch: fetchMock }));

afterEach(() => vi.restoreAllMocks());

it.each([
  ["zebra.pdf", "application/pdf"],
  ["zebra.docx", 'application/octet-stream; name="zebra.docx"'],
  ["zebra.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["zebra.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
])("an unreadable %s: the answer names it, the log line gives its type and size", async (name, mimeType) => {
  const write = vi.spyOn(logger, "write").mockReturnValue(true);
  fetchMock.mockImplementation(async (url: string) =>
    url.endsWith("/content") ? new Response("not a document") : Response.json({ id: "1", name, size: 14, webUrl: "https://files.test/1", file: { mimeType } }),
  );

  const { text } = await readFile("t", "item1");

  expect(text).toContain(name);
  const lines = JSON.stringify(write.mock.calls);
  expect(lines).toContain(`mime=${mimeType.split(";")[0]} bytes=14`);
  expect(lines).not.toContain("zebra");
});
