import { afterEach, describe, expect, it, vi } from "vitest";
import { withCallEnv } from "../call-env.js";
import { tools } from "./xyne-spaces-tools.js";

// These tests cover the tool logic against a stubbed fetch; safe-fetch has its own tests.
vi.mock("../safe-fetch.js", () => {
  const pass = (url: string, init?: RequestInit) => fetch(url, init);
  return { safeFetch: pass, configuredFetch: pass, connectionFetch: pass };
});

// Spaces' own route contract, from its source: @xyne/spec is not a dependency of this package.
type Contract = { key: string; path: string; body?: { parse(v: unknown): object }; response: { parse(v: unknown): unknown } };
const spec = new URL("../../../../spec/src/contract/api/index.ts", import.meta.url).href;
const { api } = (await import(/* @vite-ignore */ spec)) as {
  api: { tickets: { claw: { update: Contract } }; collections: { claw: { accessible: Contract } } };
};
const { update } = api.tickets.claw;
const { accessible } = api.collections.claw;

const jwt = (claims: object) => ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");
const logins = {
  person: { token: jwt({ sub: "user-1", workspaceId: "ws-1" }), authMode: "user" as const },
  bot: { token: jwt({ appId: "app-1", userId: "bot-1" }), authMode: "app" as const },
};
type Login = keyof typeof logins;

type Sent = { headers: Record<string, string>; method: string; path: string; query: Record<string, string>; body: unknown };
/** Runs a tool with Spaces answering `answer`, and returns what it sent. */
async function call(login: Login, name: string, args: Record<string, unknown>, answer: (sent: Sent) => [status: number, body: unknown]) {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    const request = {
      headers: init?.headers as Record<string, string>,
      method: init?.method ?? "GET",
      path: pathname,
      query: Object.fromEntries(searchParams),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    sent.push(request);
    const [status, body] = answer(request);
    return new Response(JSON.stringify(body), { status });
  });
  const { token, authMode } = logins[login];
  const env = { XYNE_SPACES_AGENT_TOKEN: "", XYNE_SPACES_URL: "http://spaces", XYNE_SPACES_TOKEN: token, XYNE_SPACES_SESSION_ID: "s-1", XYNE_SPACES_WORKSPACE_ID: "ws-1" };
  const tool = tools.find((t) => t.name === name)!;
  const result = await withCallEnv(env, () => tool.handler(args, { userId: "user-1", authMode }));
  return { sent, result, text: (result.content[0] as { text: string }).text };
}

const addressed = (route: Contract, params: Record<string, string> = {}) =>
  route.key.replace(route.path, `/api${route.path.replace(/:(\w+)/g, (_, name: string) => params[name]!)}`);
const updated = (...fields: string[]) => update.response.parse({ success: true, updated: fields });

afterEach(() => vi.unstubAllGlobals());

describe.each(["person", "bot"] as const)("ticket updates as a %s", (login) => {
  const fields = {
    assigneeId: "u-2", stage: "Done", groupId: "g-1", title: "New", description: "Text",
    priority: "HIGH", status: "COMPLETED", eta: "2030-01-01T00:00:00Z", tags: ["a"],
  };

  it("send every field to the contract's update route", async () => {
    const one = await call(login, "spaces-update-ticket", { ticketId: "t-1", ...fields, customFields: { MID: "m-1" } }, () => [200, updated("title")]);
    const bulk = await call(login, "spaces-update-bulk-tickets", { tickets: [{ ticketId: "t-1", ...fields }] }, () => [200, updated("title")]);
    for (const { sent } of [one, bulk]) {
      expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([addressed(update, { ticketId: "t-1" })]);
      expect(sent[0]!.headers[login === "bot" ? "Authorization" : "Cookie"]).toContain(logins[login].token);
    }
    // The contract drops a field it doesn't know, so the same keys mean it knows them all.
    expect(one.sent[0]!.body).toEqual({ ...fields, formFields: { MID: "m-1" } });
    expect(Object.keys(update.body!.parse(one.sent[0]!.body)).sort()).toEqual(Object.keys(one.sent[0]!.body as object).sort());
    expect(bulk.sent[0]!.body).toEqual(fields);
    expect(one.text).toBe("Ticket t-1 updated: title.");
    expect(bulk.result._meta?.["facts"]).toEqual({ kind: "ticket", count: "1" });
  });

  it("are sent once, whatever Spaces answers", async () => {
    const one = await call(login, "spaces-update-ticket", { ticketId: "t-1", title: "New" }, () => [504, {}]);
    const bulk = await call(login, "spaces-update-bulk-tickets", { tickets: [{ ticketId: "t-1", title: "New" }] }, () => [504, {}]);
    for (const { sent, result } of [one, bulk]) {
      expect(sent).toHaveLength(1);
      expect(result.isError).toBe(true);
    }
  });

  const three = { defaultStatus: "COMPLETED", tickets: ["t-1", "t-2", "t-3"].map((ticketId) => ({ ticketId })) };

  it("fail when no ticket was updated, with the reasons", async () => {
    const { result, text } = await call(login, "spaces-update-bulk-tickets", three, () => [403, { error: "Not allowed" }]);
    expect(result.isError).toBe(true);
    expect(result._meta?.["facts"]).toBeUndefined();
    expect(text).toMatch(/^3 of 3 tickets were not updated \(0 updated\)\./);
    expect(text).toContain("3. t-3: Spaces API 403");
    expect(text).toContain("Not allowed");
  });

  it("say first that some were not updated, in the text and the card's facts", async () => {
    const { result, text } = await call(login, "spaces-update-bulk-tickets", three, ({ path }) =>
      path.endsWith("/t-2") ? [403, { error: "Not allowed" }] : [200, updated("status")]);
    expect(result.isError).toBeUndefined();
    expect(text).toMatch(/^1 of 3 tickets were not updated \(2 updated\)\./);
    expect(result._meta?.["facts"]).toEqual({ kind: "ticket", count: "2 of 3" });
  });
});

it.each(["person", "bot"] as const)("spaces-upload-to-kb looks up the channel's collections on the contract's route as a %s", async (login) => {
  const collection = {
    id: "col-1", name: "Docs", description: null, isPrivate: false, ownerId: "u-9", scopeType: "CHANNEL", scopeId: "ch-1",
    parentId: null, rootCollectionId: null, effectiveRole: "VIEWER",
  };
  const { sent, text } = await call(login, "spaces-upload-to-kb", { channelId: "ch-1", content: "x", fileName: "a.md" }, () => [
    200,
    accessible.response.parse({ success: true, collections: [collection] }),
  ]);
  expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([addressed(accessible)]);
  expect(sent[0]!.query).toEqual({ scopeType: "CHANNEL", scopeId: "ch-1" });
  expect(text).toContain("Docs (col-1, role=VIEWER)");
});
