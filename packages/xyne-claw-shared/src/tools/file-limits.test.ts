import { afterEach, describe, expect, it, vi } from "vitest";
import { docxOf, ledger, LETTER, zipOf } from "../attachments/__fixtures__/office-files.js";
import { readDriveFile } from "./google/drive.js";
import { getAttachment } from "./google/gmail.js";
import { readFile } from "./microsoft/onedrive.js";

const MB = 1024 * 1024;
const ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const OVER = "The file is over 100 MB, the most that can be read here.";

/** A reply of far more than the limit that states no size; counts what was taken from it. */
function endless() {
  const taken = { mb: 0 };
  const chunk = new Uint8Array(MB);
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (++taken.mb > 300) return c.close();
      c.enqueue(chunk);
    },
  });
  return { taken, response: new Response(body) };
}

/** Answers `meta` for the file's details and `file` for its content. */
function serve(meta: unknown, file: () => Response, isContent: (url: string) => boolean) {
  const fetch = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (isContent(url)) return file();
    if (new URL(url).hostname === "sheets.googleapis.com") return new Response("{}", { status: 400 });
    return Response.json(meta);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const drive = (mimeType: string, file: () => Response) => serve({ id: ID, name: "f", mimeType }, file, (u) => u.includes("alt=media") || u.includes("export"));
const oneDrive = (name: string, mimeType: string, file: () => Response) =>
  serve({ id: ID, name, file: { mimeType }, "@microsoft.graph.downloadUrl": "https://x.sharepoint.com/f" }, file, (u) => new URL(u).hostname === "x.sharepoint.com" || u.endsWith("/content"));

afterEach(() => vi.unstubAllGlobals());

describe("downloads", () => {
  it.each(["text/plain", "image/png", XLSX, "application/vnd.google-apps.document"])("from Drive stop just past 100 MB (%s)", async (mime) => {
    const { taken, response } = endless();
    drive(mime, () => response);
    expect((await readDriveFile("t", ID)).text).toBe(OVER);
    expect(taken.mb).toBeGreaterThan(100);
    expect(taken.mb).toBeLessThan(105);
  });

  it("from OneDrive stop just past 100 MB, without a second try", async () => {
    const { taken, response } = endless();
    const fetch = oneDrive("f.txt", "text/plain", () => response);
    expect((await readFile("t", ID)).text).toBe(OVER);
    expect(taken.mb).toBeGreaterThan(100);
    expect(taken.mb).toBeLessThan(105);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("are not started when the reply states a larger size", async () => {
    const { taken, response } = endless();
    response.headers.set("content-length", String(101 * MB));
    drive("text/plain", () => response);
    expect((await readDriveFile("t", ID)).text).toBe(OVER);
    expect(taken.mb).toBeLessThan(3);
  });

  it("give the whole file below that", async () => {
    drive("text/plain", () => new Response("héllo"));
    expect((await readDriveFile("t", ID)).text).toBe("File: f\n\nhéllo");
    drive("application/vnd.google-apps.document", () => new Response("\uFEFFhéllo"));
    expect((await readDriveFile("t", ID)).text).toBe("File: f (exported as txt)\n\nhéllo");
  });
});

describe("Office files", () => {
  const sheet = "Date,Rich text,,\"Say \"\"hi\"\", ok\"\n\n\n2026-01-01,2026-01-01 12:00,1234.5,TRUE";

  it("read the same from Drive and OneDrive", async () => {
    const file = await ledger();
    drive(XLSX, () => new Response(new Uint8Array(file)));
    expect((await readDriveFile("t", ID)).text).toContain(`File: f (xlsx)\n\n--- Sheet: Q1 & Q2 ---\n${sheet}`);
    oneDrive("f.xlsx", XLSX, () => new Response(new Uint8Array(file)));
    expect((await readFile("t", ID)).text).toContain(`File: f.xlsx (Excel spreadsheet)\n\n--- Sheet: Q1 & Q2 ---\n${sheet}`);
    const letter = await docxOf(LETTER);
    oneDrive("f.docx", DOCX, () => new Response(new Uint8Array(letter)));
    expect((await readFile("t", ID)).text).toBe(
      "File: f.docx (Word document)\n\nPlan & budget\n\nFirst half\tsecond\nnext line\n\nName\n\tCost\n\nDesk\n\t€40 <net>\n\nEnd",
    );
  });

  it("are answered with the limit when they unpack to more", async () => {
    const file = await zipOf({ "xl/sharedStrings.xml": Buffer.alloc(51 * MB, " ") }, "STORE");
    const document = await zipOf({ "word/document.xml": Buffer.alloc(51 * MB, " ") }, "STORE");
    const message = "This file is too large to read here: a part of it is over 50 MB when unpacked.";
    drive(XLSX, () => new Response(new Uint8Array(file)));
    expect((await readDriveFile("t", ID)).text).toBe(message);
    oneDrive("f.docx", DOCX, () => new Response(new Uint8Array(document)));
    expect((await readFile("t", ID)).text).toBe(message);
    serve({ data: file.toString("base64url"), size: file.length }, () => new Response(), () => false);
    expect((await getAttachment("t", "m", "a", "f.xlsx", XLSX)).text).toBe(message);
  }, 30_000);
});
