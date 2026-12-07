/**
 * claw-auth's SDLC repository access route: it passes a run's question on to Spaces and passes
 * back where the repository lives and the commit identity. Nothing else gets through it, in
 * either direction, whatever Spaces answers.
 */
import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tokenUser: "claw-user-1",
  aliases: ["claw-user-1", "spaces-user-1"],
  spaces: { status: 200, body: {} as Record<string, unknown> },
  toSpaces: [] as { url: string; headers: Record<string, string>; body: Record<string, unknown> }[],
}));

vi.mock("../config.js", () => ({ CONFIG: { spacesInternalUrl: "http://spaces.internal" } }));
vi.mock("../lib/service-assertion.js", () => ({
  requireRuntime: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  serviceAuthHeaders: (audience: string, method: string, url: string) => ({ "x-service-assertion": `to ${audience}: ${method} ${url}` }),
}));
vi.mock("../middleware/require-session-token.js", () => ({
  requireSessionToken: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.session = { userId: state.tokenUser, sessionId: req.params["sessionId"] ?? "" };
    next();
  },
}));
vi.mock("../lib/users-jit.js", () => ({
  userIdAliasesFor: vi.fn(async () => state.aliases),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-user-1"),
}));

// made up
const LOGIN = "TEST-ONLY-login-0123456789";
const repository = { name: "app", cloneUrl: "https://git.example.test/acme/app.git", baseBranch: "main" };
const identity = { name: "Test Committer", email: "committer@example.test" };

let server: Server;
let base = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  const { sdlcRepositoryAccessRouter } = await import("./sdlc-repository-access.js");
  const app = express();
  app.use(express.json());
  app.use("/claw/api/v1/sessions", sdlcRepositoryAccessRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/claw/api/v1/sessions`;
  // calls to Spaces are answered here; calls to this test's own server go through
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("http://spaces.internal/")) return realFetch(input, init);
    state.toSpaces.push({ url, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(JSON.stringify(state.spaces.body), { status: state.spaces.status, headers: { "content-type": "application/json" } });
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeEach(() => {
  state.toSpaces.length = 0;
  state.spaces = { status: 200, body: { success: true, repository, identity } };
});

const ask = async (body: Record<string, unknown>, path = "run-1/sdlc/repository-access") => {
  const response = await realFetch(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, text: await response.text() };
};

describe("POST /sessions/:id/sdlc/repository-access", () => {
  it("asks Spaces for the repository and passes back its address and the commit identity", async () => {
    const answer = await ask({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "spaces-user-1" });

    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({ success: true, repository, identity });
    expect(state.toSpaces).toHaveLength(1);
    expect(state.toSpaces[0]!.url).toBe("http://spaces.internal/api/internal/sdlc/vcs/repository-access");
    expect(state.toSpaces[0]!.body).toEqual({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "spaces-user-1" });
    expect(state.toSpaces[0]!.headers).toMatchObject({
      "x-service-assertion": "to xyne-spaces: POST http://spaces.internal/api/internal/sdlc/vcs/repository-access",
      "x-xyne-acting-user-id": "spaces-user-1",
    });
  });

  it("passes back nothing but those fields, even when Spaces answers with a login", async () => {
    state.spaces.body = { success: true, repository, identity, envelope: { version: 1, ciphertext: LOGIN }, username: "someone", password: LOGIN, token: LOGIN };

    const answer = await ask({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "spaces-user-1" });

    expect(answer.status).toBe(200);
    expect(answer.text).not.toContain(LOGIN);
    expect(Object.keys(JSON.parse(answer.text) as object).sort()).toEqual(["identity", "repository", "success"]);
  });

  it("sends Spaces only the three fields of the question, whatever the caller adds", async () => {
    await ask({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "spaces-user-1", sandboxPublicKey: "a-key", sandboxId: "sbx-1", extra: "x" });
    expect(state.toSpaces[0]!.body).toEqual({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "spaces-user-1" });
  });

  it("refuses an actor who is not the run's own user, without asking Spaces", async () => {
    const answer = await ask({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "someone-else" });
    expect(answer.status).toBe(403);
    expect(JSON.parse(answer.text)).toEqual({ success: false, error: "SDLC repository access binding mismatch" });
    expect(state.toSpaces).toEqual([]);
  });

  it("passes on Spaces' refusal with its reason and nothing else", async () => {
    state.spaces = { status: 403, body: { success: false, error: "You are not a member of this repository", password: LOGIN } };
    const answer = await ask({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "spaces-user-1" });
    expect(answer.status).toBe(403);
    expect(JSON.parse(answer.text)).toEqual({ success: false, error: "You are not a member of this repository" });
  });

  it("answers no identity as null", async () => {
    state.spaces.body = { success: true, repository };
    const answer = await ask({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "spaces-user-1" });
    expect(JSON.parse(answer.text)).toEqual({ success: true, repository, identity: null });
  });

  it("the route that used to fetch a sandbox login is gone", async () => {
    const answer = await ask({ repoId: "repo-1", workspaceId: "ws-1", actorUserId: "spaces-user-1" }, "run-1/sdlc/runtime-credentials/bootstrap");
    expect(answer.status).toBe(404);
    expect(state.toSpaces).toEqual([]);
  });
});
