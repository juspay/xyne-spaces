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

  it("pads binary base64 sent without its padding", () => {
    const pdf = Buffer.from("%PDF-1.4 tiny").toString("base64");
    expect(pdf.endsWith("=")).toBe(true);
    expect(attachmentBase64(pdf.replace(/=+$/, ""), "application/pdf")).toBe(pdf);
  });

  it("reads URL-safe base64 for binary files", () => {
    const bytes = Buffer.from([0xfb, 0xff, 0xbf, 0x3e, 0x3f]);
    const urlSafe = bytes.toString("base64url");
    expect(attachmentBase64(urlSafe, "image/png")).toBe(bytes.toString("base64"));
  });

  it("keeps base64 of a text file that is not UTF-8", () => {
    const latin1 = Buffer.from("name,city\nJosé,Málaga\nRenée,Zürich\n", "latin1").toString("base64");
    expect(attachmentBase64(latin1, "text/csv")).toBe(latin1);
  });

  it("keeps hashes and IDs that happen to read as base64 as text", () => {
    const samples = [
      "AKIAIOSFODNN7EXAMPLE",
      "Configuration123",
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "0f8fad5bd9cb469fa16570867728950e\n6ecd8c99d4c5406e9bb4c7e1b1e5a4f2\n",
    ];
    for (const text of samples) {
      expect(Buffer.from(attachmentBase64(text, "text/plain"), "base64").toString("utf8")).toBe(text);
    }
  });

  it("treats a short list of words as text", () => {
    const words = "apple\nbanana\ncherries\ndates";
    expect(Buffer.from(attachmentBase64(words, "text/plain"), "base64").toString("utf8")).toBe(words);
  });

  it("refuses binary content that is not base64", async () => {
    await expect(send("report.pdf", "application/pdf", "%PDF-1.4 not encoded")).rejects.toThrow(/base64/);
  });

  it("still requires every field", async () => {
    await expect(send("a.csv", "text/csv", "  ")).rejects.toThrow(/required/);
    await expect(send("", "text/csv", csv)).rejects.toThrow(/fileName/);
  });
});
