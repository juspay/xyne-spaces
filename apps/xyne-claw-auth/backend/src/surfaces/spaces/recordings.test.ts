import { describe, expect, it } from "vitest";
import { recordingsOf } from "./recordings.js";

const video = (attachmentId: string, over: object = {}) => ({ attachmentId, fileName: `${attachmentId}.mp4`, mimeType: "video/mp4", fileSize: 10, ...over });

describe("recordingsOf", () => {
  it("references the recordings and leaves other files alone", () => {
    expect(recordingsOf([video("a", { fileName: "x/y.mov", mimeType: "application/octet-stream" }), { attachmentId: "doc", fileName: "doc.pdf", mimeType: "application/pdf", fileSize: 5 }])).toEqual({
      refs: [{ attachmentId: "a", fileName: "x_y.mov", mimeType: "video/mov", fileSize: 10 }],
      dropped: [],
    });
  });

  it("says why one is left out", () => {
    const { refs, dropped } = recordingsOf([video("none", { fileSize: undefined }), video("big", { fileSize: 2 ** 31 }), ...["1", "2", "3", "4", "5"].map((id) => video(id))]);
    expect(refs.map((r) => r.attachmentId)).toEqual(["1", "2", "3", "4"]);
    expect(dropped.map((d) => d.name)).toEqual(["none.mp4", "big.mp4", "5.mp4"]);
  });
});
