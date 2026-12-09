import { describe, expect, it, vi } from "vitest";

/** The exact request Meta's copy-code authentication template needs: the code
 *  twice, as the body parameter and as the url-button parameter at index 0. */
const requests: Array<{ url: string; hosts: readonly string[]; body: Record<string, unknown> }> = [];
// Graph calls go through providerFetch (its host policy is covered in
// lib/safe-fetch.provider.test.ts); record what reaches it instead of dialling Meta.
vi.mock("../../lib/safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/safe-fetch.js")>()),
  providerFetch: vi.fn(async (url: string, hosts: readonly string[], init: RequestInit) => {
    requests.push({ url, hosts, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return new Response(JSON.stringify({ messages: [{ id: "wamid.SENT" }] }), { status: 200 });
  }),
}));
vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { whatsappCloudPlugin } = await import("./plugin.js");

describe("whatsapp-cloud sendAuthCode", () => {
  it("sends Meta's copy-code authentication template shape, to Graph only", async () => {
    const ref = await whatsappCloudPlugin.sendAuthCode!(
      { phoneNumberId: "100000000000001", accessToken: "test-token" },
      "15555550123",
      { name: "fake_verify_code", language: "en_US" },
      "424242",
    );
    expect(ref).toEqual({ chatId: "15555550123", messageId: "wamid.SENT" });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://graph.facebook.com/v23.0/100000000000001/messages");
    expect(requests[0]!.hosts).toEqual(["graph.facebook.com"]);
    expect(requests[0]!.body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "15555550123",
      type: "template",
      template: {
        name: "fake_verify_code",
        language: { code: "en_US" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "424242" }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "424242" }] },
        ],
      },
    });
  });
});
