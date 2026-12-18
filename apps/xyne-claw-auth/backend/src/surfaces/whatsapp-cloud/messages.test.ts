import { describe, expect, it } from "vitest";
import { parseCloudStatuses, parseCloudWebhook } from "./messages.js";

// The parser requires Meta's real envelope: object, field: "messages".
const wrap = (message: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [
    {
      changes: [
        {
          field: "messages",
          value: { contacts: [{ wa_id: "919", profile: { name: "Priya" } }], messages: [message] },
        },
      ],
    },
  ],
});

const base = { from: "919", id: "wamid.1", timestamp: "1700000000" };

describe("parseCloudWebhook media", () => {
  it("keeps a captionless photo instead of dropping it as empty", () => {
    // It used to be discarded here: no text, so nothing reached the agent.
    const [msg] = parseCloudWebhook(wrap({ ...base, type: "image", image: { id: "media-1", mime_type: "image/png" } }));
    expect(msg).toMatchObject({ messageId: "wamid.1", text: "" });
    expect(msg?.media).toEqual({ mediaId: "media-1", kind: "image", mimeType: "image/png", fileName: "image.jpg" });
  });

  it("carries a document's real filename and caption", () => {
    const [msg] = parseCloudWebhook(
      wrap({
        ...base,
        type: "document",
        document: { id: "media-2", mime_type: "application/pdf", filename: "invoice.pdf", caption: "have a look" },
      }),
    );
    expect(msg?.text).toBe("have a look");
    expect(msg?.media).toMatchObject({ mediaId: "media-2", kind: "document", fileName: "invoice.pdf" });
  });

  it("recognises a voice note", () => {
    const [msg] = parseCloudWebhook(
      wrap({ ...base, type: "audio", audio: { id: "media-3", mime_type: "audio/ogg; codecs=opus", voice: true } }),
    );
    expect(msg?.media).toMatchObject({ kind: "audio", mediaId: "media-3" });
  });

  it("falls back to sane defaults when Meta omits the mime type", () => {
    const [msg] = parseCloudWebhook(wrap({ ...base, type: "video", video: { id: "media-4" } }));
    expect(msg?.media).toMatchObject({ mimeType: "video/mp4", fileName: "video.mp4" });
  });

  it("still drops a message that carries nothing at all", () => {
    expect(parseCloudWebhook(wrap({ ...base, type: "text", text: { body: "  " } }))).toHaveLength(0);
    // A media node with no id is not a file we can ever fetch.
    expect(parseCloudWebhook(wrap({ ...base, type: "image", image: {} }))).toHaveLength(0);
  });

  it("leaves plain text untouched", () => {
    const [msg] = parseCloudWebhook(wrap({ ...base, type: "text", text: { body: "hello" } }));
    expect(msg?.text).toBe("hello");
    expect(msg?.media).toBeUndefined();
  });
});

describe("parseCloudWebhook forms", () => {
  const flowReply = (responseJson: string) =>
    wrap({ ...base, type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { name: "flow", body: "Sent", response_json: responseJson } } });

  it("carries a submitted form as its token and fields, even with no text", () => {
    const [msg] = parseCloudWebhook(flowReply(JSON.stringify({ flow_token: "tok-1", q0_one: "1", q1_many: ["0", "2"] })));
    expect(msg?.text).toBe("");
    expect(msg?.formReply).toEqual({ token: "tok-1", fields: { q0_one: "1", q1_many: ["0", "2"] } });
  });

  it("drops a submission it cannot read rather than throwing", () => {
    expect(parseCloudWebhook(flowReply("not json"))).toEqual([]);
    expect(parseCloudWebhook(flowReply(JSON.stringify({ q0_one: "1" })))).toEqual([]);
  });
});

describe("parseCloudStatuses", () => {
  const statuses = (items: unknown[]) => ({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ field: "messages", value: { statuses: items } }] }],
  });

  it("reads delivery receipts, with Meta's error on a failure", () => {
    expect(
      parseCloudStatuses(
        statuses([
          { id: "wamid.A", status: "delivered", recipient_id: "919" },
          { id: "wamid.B", status: "failed", errors: [{ code: 131026, title: "Message undeliverable" }] },
        ]),
      ),
    ).toEqual([
      { messageId: "wamid.A", status: "delivered" },
      { messageId: "wamid.B", status: "failed", errorCode: 131026, errorTitle: "Message undeliverable" },
    ]);
  });

  it("skips anything it does not understand instead of throwing", () => {
    expect(parseCloudStatuses(statuses([{ status: "delivered" }, { id: "wamid.C", status: "deleted" }, null]))).toEqual([]);
    expect(parseCloudStatuses({ object: "page" })).toEqual([]);
    expect(parseCloudStatuses(null)).toEqual([]);
  });

  it("finds no receipts in a payload that only carries messages", () => {
    expect(parseCloudStatuses(wrap({ ...base, type: "text", text: { body: "hi" } }))).toEqual([]);
  });
});
