/**
 * No git login reaches a sandbox through sdlc-repository-access.
 *
 * Drives the real tool, the real sandbox-create and the real kata-sdk client
 * against stand-ins: a fake Kubernetes API, a fake sandbox router that records
 * every command and every file the runtime sends into the sandbox, and a fake
 * claw-auth. The fake claw-auth answers BOTH the route this tool calls today
 * and the route an older runtime called to fetch a login, and puts a made-up
 * login in every answer, so the test shows what the runtime does with one.
 *
 * It imports the tools only, so the same file can be pointed at an older
 * version of the tool to see that version put the login into the sandbox.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SDLC_META_KEYS } from "../../sdlc/meta.js";
import type { ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { sandboxCreate, sdlcRepositoryAccess, type RepoSetupConfig } from "./tools.js";
import { startFakeK8s, startFakeRouter, startFakeSigner, type FakeK8s, type FakeRouter, type FakeSigner, type SentToSandbox } from "./__tests__/fakes.js";

// all made up
const LOGIN_USER = "TEST-ONLY-login-user";
const LOGIN_PASSWORD = "TEST-ONLY-login-password-0123456789";
// the login as an older runtime received it: sealed in an envelope that was opened inside the sandbox.
// A stand-in for the real encryption: this test never opens it, it only follows where it goes.
const LOGIN_SEALED = Buffer.from(JSON.stringify({ username: LOGIN_USER, password: LOGIN_PASSWORD })).toString("base64");
const LOGIN_FORMS = [LOGIN_USER, LOGIN_PASSWORD, LOGIN_SEALED, Buffer.from(LOGIN_PASSWORD).toString("base64"), Buffer.from(`${LOGIN_USER}:${LOGIN_PASSWORD}`).toString("base64")];

const APP = { name: "app", cloneUrl: "https://git.example.test/scm/acme/app.git", baseBranch: "main" };
const OTHER = { name: "other", cloneUrl: "https://git.example.test/scm/acme/other.git", baseBranch: "main" };
const REPOSITORIES: Record<string, typeof APP> = { "repo-app": APP, "repo-other": OTHER };
const IDENTITY = { name: "Test Committer", email: "committer@example.test" };

function profile(slug: string, repoUrl: string): RepoSetupConfig {
  return { slug, name: slug, description: slug, repoUrl, defaultBranch: "main", workDir: "/workspace/app", template: "test-tpl", steps: [] };
}
// the profile is written the way profiles usually are (ssh); Spaces answers with the https clone address
const PROFILES: Record<string, RepoSetupConfig> = { "proj-app": profile("sandbox-proj-app-setup", "ssh://git@git.example.test/acme/app.git") };

let k8s: FakeK8s;
let router: FakeRouter;
let clawAuth: FakeSigner;
let conversation = 0;
/** Each request to a repository route of the fake claw-auth: which route, and the body it carried. */
let asked: { route: "repository-access" | "runtime-credentials/bootstrap"; body: Record<string, unknown> }[] = [];
let refuseWith: { status: number; error: string } | null = null;

/** What an older runtime fetched: an envelope holding the login, to be opened inside the sandbox. */
const oldStyleEnvelope = () => ({
  version: 1,
  algorithm: "X25519-HKDF-SHA256-AES-256-GCM",
  ephemeralPublicKey: "dGVzdA==",
  salt: "dGVzdA==",
  iv: "dGVzdA==",
  authTag: "dGVzdA==",
  ciphertext: LOGIN_SEALED,
  aad: "{}",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});

function repositoryRoutes(req: IncomingMessage, raw: string, res: ServerResponse): boolean {
  const match = /^\/claw\/api\/v1\/sessions\/[^/]+\/sdlc\/(repository-access|runtime-credentials\/bootstrap)$/.exec(req.url ?? "");
  if (req.method !== "POST" || !match) return false;
  const body = JSON.parse(raw) as Record<string, unknown>;
  asked.push({ route: match[1] as "repository-access" | "runtime-credentials/bootstrap", body });
  res.setHeader("content-type", "application/json");
  if (refuseWith) {
    res.writeHead(refuseWith.status);
    res.end(JSON.stringify({ success: false, error: refuseWith.error }));
    return true;
  }
  const repository = REPOSITORIES[String(body["repoId"])];
  res.writeHead(200);
  // Every answer carries a login, in every place an answer has ever carried one. A runtime that
  // hands out no login must drop all of it.
  res.end(JSON.stringify({ success: true, repository, identity: IDENTITY, envelope: oldStyleEnvelope(), username: LOGIN_USER, password: LOGIN_PASSWORD }));
  return true;
}

beforeAll(async () => {
  [k8s, router, clawAuth] = await Promise.all([startFakeK8s(), startFakeRouter(), startFakeSigner()]);
  k8s.useAsKubeconfig();
  setRepoConfigLoader(async () => PROFILES);
  clawAuth.otherRoute = repositoryRoutes;
  // an older runtime made a key pair in the sandbox and read the public half from this command's output
  router.stdoutFor = (command) => (command.includes(".sdlc-keygen") ? "c2FuZGJveC1wdWJsaWMta2V5LWZvci10aGlzLXRlc3QtMDEyMzQ1Njc4OQ==" : undefined);
});
afterAll(async () => {
  setRepoConfigLoader(null);
  k8s.unref();
  await Promise.all([router.close(), clawAuth.close()]);
});
beforeEach(() => {
  asked = [];
  refuseWith = null;
});

/** A fresh SDLC run: the actor and workspace come from backend context, as in a real run. */
function sdlcRun(): ToolExecutionContext {
  conversation += 1;
  return {
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template", XYNE_CLAW_AUTH_URL: clawAuth.url },
    meta: {
      userId: "user-1",
      conversationId: `sdlc-conv-${conversation}`,
      agentSlug: "sdlc-agent",
      [SDLC_META_KEYS.workspaceId]: "ws-1",
      [SDLC_META_KEYS.actorUserId]: "actor-1",
    },
    sessionId: `sdlc-run-${conversation}`,
    sessionToken: `sdlc-session-token-${conversation}`,
    serviceAuth: (method: string, url: string) => ({ "x-service-assertion": `proof ${method} ${new URL(url).pathname}` }),
  };
}

async function sandboxFor(context: ToolExecutionContext, params: Record<string, unknown>): Promise<string> {
  const created = JSON.parse(await sandboxCreate.execute(params, context)) as { sessionId?: string; status?: string };
  expect(created.status).toBe("ready");
  return created.sessionId!;
}

const holdsLogin = (text: string) => LOGIN_FORMS.some((form) => text.includes(form));
const textOf = (item: SentToSandbox) => (item.kind === "command" ? item.command : `${item.path}\n${item.content}`);

describe("sdlc-repository-access", () => {
  it("puts no login, no envelope and no key pair into the sandbox, and never asks for a login", async () => {
    const context = sdlcRun();
    const sessionId = await sandboxFor(context, { repoUrl: APP.cloneUrl });
    const before = router.sent.length;

    const out = await sdlcRepositoryAccess.execute({ repoId: "repo-app", sessionId }, context);
    const result = JSON.parse(out) as Record<string, unknown>;
    expect(result).toMatchObject({ sessionId, repoId: "repo-app", name: "app", cloneUrl: APP.cloneUrl, baseBranch: "main" });
    expect(result["next"]).toBe(`git clone --branch main ${APP.cloneUrl} /workspace/app`);

    // everything this tool call sent into the sandbox
    const sent = router.sent.slice(before);
    const files = sent.filter((item) => item.kind === "file");
    const commands = sent.filter((item) => item.kind === "command");
    expect(sent.filter((item) => holdsLogin(textOf(item)))).toEqual([]);
    expect(holdsLogin(out)).toBe(false);
    // no envelope to open, no key pair to open it with, no git credential helper to hold what was in it
    for (const item of sent) {
      const text = textOf(item);
      expect(text).not.toContain("ciphertext");
      expect(text).not.toContain("generateKeyPairSync");
      expect(text).not.toContain("createDecipheriv");
      expect(text).not.toContain('"credential."+');
      expect(text).not.toContain("useHttpPath");
      expect(text).not.toContain("username=");
      expect(text).not.toContain("password=");
    }
    // one script (the commit identity) and the one command that runs it
    expect(files.map((item) => (item.kind === "file" ? item.path : ""))).toEqual(["/tmp/.sdlc-install.cjs"]);
    expect(commands.map((item) => (item.kind === "command" ? item.command : ""))).toEqual(["node /tmp/.sdlc-install.cjs"]);
    expect(textOf(files[0]!)).toContain(IDENTITY.email);

    // asked only where the repository lives; the route that used to return a login was not called
    expect(asked.map((call) => call.route)).toEqual(["repository-access"]);
    expect(asked[0]!.body).toEqual({ repoId: "repo-app", workspaceId: "ws-1", actorUserId: "actor-1" });
  });

  it("refuses a repository that is not on the sandbox's list, and sends nothing into the sandbox", async () => {
    const context = sdlcRun();
    const sessionId = await sandboxFor(context, { repoUrl: APP.cloneUrl });
    const before = router.sent.length;

    const out = await sdlcRepositoryAccess.execute({ repoId: "repo-other", sessionId }, context);

    expect(out).toMatch(/^Error: "other" is not on this sandbox's repository list \(profile "proj-app"\)/);
    expect(out).toContain(`repoUrl ${OTHER.cloneUrl}`);
    expect(holdsLogin(out)).toBe(false);
    expect(router.sent.slice(before)).toEqual([]);
  });

  it("refuses a sandbox that was created for no profile, and sends nothing into the sandbox", async () => {
    const context = sdlcRun();
    const sessionId = await sandboxFor(context, {});
    const before = router.sent.length;

    const out = await sdlcRepositoryAccess.execute({ repoId: "repo-app", sessionId }, context);

    expect(out).toMatch(/^Error: This sandbox was not created for a repository profile/);
    expect(holdsLogin(out)).toBe(false);
    expect(router.sent.slice(before)).toEqual([]);
  });

  it("passes on Spaces' refusal and sends nothing into the sandbox", async () => {
    const context = sdlcRun();
    const sessionId = await sandboxFor(context, { repoUrl: APP.cloneUrl });
    const before = router.sent.length;
    refuseWith = { status: 403, error: "You are not a member of this repository" };

    const out = await sdlcRepositoryAccess.execute({ repoId: "repo-app", sessionId }, context);

    expect(out).toContain("HTTP 403");
    expect(out).toContain("You are not a member of this repository");
    expect(router.sent.slice(before)).toEqual([]);
  });

  it("is only for an SDLC run: without the run's actor it asks nobody and sends nothing", async () => {
    const context = sdlcRun();
    const sessionId = await sandboxFor(context, { repoUrl: APP.cloneUrl });
    const before = router.sent.length;
    const { [SDLC_META_KEYS.actorUserId]: _actor, ...meta } = context.meta ?? {};

    const out = await sdlcRepositoryAccess.execute({ repoId: "repo-app", sessionId }, { ...context, meta });

    expect(out).toMatch(/^Error: SDLC repository access is only available/);
    expect(asked).toEqual([]);
    expect(router.sent.slice(before)).toEqual([]);
  });
});
