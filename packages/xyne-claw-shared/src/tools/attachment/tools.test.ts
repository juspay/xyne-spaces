import { describe, expect, it } from "vitest";
import { attachmentBase64, sendAttachmentTool } from "./tools.js";

const MARKER = /^\[ATTACHMENT:([^:]+):([^\]]+)\]\n([A-Za-z0-9+/=]+)$/;
const csv = "name,owner,due\nShip panel,Aryan,2026-12-20\n";
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

async function send(fileName: string, mimeType: string, data: string) {
  return String(await sendAttachmentTool.execute({ fileName, mimeType, data }, {} as never));
}

describe("send-attachment", () => {
  it("sends plain CSV text as the file's bytes", async () => {
    const out = await send("tasks.csv", "text/csv", csv);
    const m = out.match(MARKER);
    expect(m?.[1]).toBe("tasks.csv");
    expect(Buffer.from(m?.[3] ?? "", "base64").toString("utf8")).toBe(csv);
  });

  it("keeps base64 content as it is", async () => {
    const out = await send("tasks.csv", "text/csv", b64(csv));
    expect(out.match(MARKER)?.[3]).toBe(b64(csv));
  });

  it("joins base64 wrapped over lines", async () => {
    const wrapped = b64(csv).replace(/(.{16})/g, "$1\n");
    const out = await send("tasks.csv", "text/csv", wrapped);
    expect(out.match(MARKER)?.[3]).toBe(b64(csv));
  });

  it("treats short text that only looks like base64 as text", () => {
    expect(Buffer.from(attachmentBase64("test", "text/plain"), "base64").toString("utf8")).toBe("test");
  });

  it("accepts text types with parameters and structured suffixes", () => {
    expect(attachmentBase64("# Hi", "text/markdown; charset=utf-8")).toBe(b64("# Hi"));
    expect(attachmentBase64('{"a":1}', "application/json")).toBe(b64('{"a":1}'));
    expect(attachmentBase64("<svg/>", "image/svg+xml")).toBe(b64("<svg/>"));
  });

  it("keeps binary base64", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
    expect(attachmentBase64(png, "image/png")).toBe(png);
  });

  it("refuses binary content that is not base64", async () => {
    await expect(send("report.pdf", "application/pdf", "%PDF-1.4 not encoded")).rejects.toThrow(/base64/);
  });

  it("still requires every field", async () => {
    await expect(send("a.csv", "text/csv", "  ")).rejects.toThrow(/required/);
    await expect(send("", "text/csv", csv)).rejects.toThrow(/fileName/);
  });
});
