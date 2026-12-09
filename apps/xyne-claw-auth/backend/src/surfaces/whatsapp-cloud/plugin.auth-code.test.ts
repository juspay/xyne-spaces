import { describe, expect, it, vi } from "vitest";

/** The exact request Meta's copy-code authentication template needs: the code
 *  twice, as the body parameter and as the url-button parameter at index 0. */
const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
// Partial: only fetch is replaced; modules imported alongside still need the
// rest of undici (Agent, EnvHttpProxyAgent).
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof import("undici")>()),
  fetch: vi.fn(async (url: string, init: { body: string }) => {
    requests.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.SENT" }] }) };
  }),
}));
vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { whatsappCloudPlugin } = await import("./plugin.js");

describe("whatsapp-cloud sendAuthCode", () => {
  it("sends Meta's copy-code authentication template shape", async () => {
    const ref = await whatsappCloudPlugin.sendAuthCode!(
      { phoneNumberId: "100000000000001", accessToken: "test-token" },
      "15555550123",
      { name: "fake_verify_code", language: "en_US" },
      "424242",
    );
    expect(ref).toEqual({ chatId: "15555550123", messageId: "wamid.SENT" });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toMatch(/\/100000000000001\/messages$/);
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
