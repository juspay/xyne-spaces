import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const webhook = readFileSync(join(__dirname, "webhook.ts"), "utf8");

function between(start: string, end: string): string {
  const from = webhook.indexOf(start);
  const to = webhook.indexOf(end, from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return webhook.slice(from, to);
}

describe("/webhook/result marks agent files posted to the thread", () => {
  it("marks files in one place only", () => {
    expect(webhook.match(/markFilesPostedToThread\(/g)).toHaveLength(1);
  });

  it("marks them only after the Spaces upload to the thread succeeds", () => {
    const upload = between(
      "} else if (prepared.attachments.length > 0) {",
      "// The attachment upload (Spaces /files/filesUpload) failed",
    );
    const uploaded = upload.indexOf('await spacesAppFetchMultipart("/files/filesUpload", form, token);');
    const marked = upload.indexOf("markFilesPostedToThread(");
    expect(uploaded).toBeGreaterThan(-1);
    expect(marked).toBeGreaterThan(uploaded);
    expect(upload.slice(uploaded, marked)).not.toContain("catch (err)");
  });

  it("never marks automation and forwarded results", () => {
    const forward = between("if (ctx.resultForwardUrl) {", "// Safety net: a headless/automation run has no Spaces channel");
    expect(forward).not.toContain("markFilesPostedToThread");
    expect(forward).not.toContain("persistedFiles");
  });

  it("never marks a reply the create-agent draft card replaces", () => {
    const draft = between("if (draftCardIsTheReply) {", "} else if (prepared.attachments.length > 0) {");
    expect(draft).not.toContain("markFilesPostedToThread");
  });

  it("never marks copilot replies, which keep no files on the transcript", () => {
    const copilot = between("if (payload.attachments?.length) {\n        // Run the combined reply", "// Post pending write action approvals");
    expect(copilot).not.toContain("markFilesPostedToThread");
  });
});
