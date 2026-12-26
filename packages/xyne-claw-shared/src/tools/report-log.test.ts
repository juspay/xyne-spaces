import { afterEach, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { createHtmlReportTool } from "./create-report/tools.js";
import { createDeskReportTool } from "./desk-report/tools.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  ["create-html-report", createHtmlReportTool, /rendered \(\d+\.\dKB from 3-char markdown/],
  ["create-desk-report", createDeskReportTool, /generated \d+ chars/],
])("%s: the file is named after the title, the log line gives its size", async (slug, tool, size) => {
  const write = vi.spyOn(logger, "write").mockReturnValue(true);

  const out = await tool.execute({ title: "Zebra plan", summary: "s", detailsMarkdown: "# d" });

  expect(out).toContain("[ATTACHMENT:zebra-plan");
  const lines = JSON.stringify(write.mock.calls);
  expect(lines).toContain(slug);
  expect(lines).toMatch(size);
  expect(lines.toLowerCase()).not.toContain("zebra");
});
