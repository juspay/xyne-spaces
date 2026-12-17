import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  checkGitScopeAnswer,
  checkSealedBundle,
  gitScopeSignerUrl,
  GitScopeSignerError,
  requestSealedBundle,
  sealedBundleForProfile,
  type GitScopeSignerTransport,
  type GitScopeSignRequest,
} from "./git-scope-signer.js";
import { isSharedSandboxProfileKey, SHARED_SANDBOX_PROFILE_KEYS } from "./shared-profile-keys.js";
import { standInBundleOf, startFakeSigner, type FakeSigner } from "./__tests__/fakes.js";

const NOW = Math.floor(Date.now() / 1000);

const request: GitScopeSignRequest = {
  profile: "proj-a",
  claimName: "kata-claim-1234abcd",
  namespace: "test-ns",
  template: "test-tpl",
  endTime: NOW + 3600,
};
/** A Kubernetes-shaped uid, made up. TEST ONLY. */
const UID = "00000000-0000-4000-8000-000000000001";
const APP = { repo: "example.test/acme/app", access: "rw" as const };

describe("checkGitScopeAnswer: claw-auth's answer", () => {
  it("takes exactly { allowed: true }", () => {
    expect(checkGitScopeAnswer({ allowed: true })).toBeNull();
  });

  it("refuses anything else, without repeating it", () => {
    expect(checkGitScopeAnswer(undefined)).toBe("no yes (allowed: true)");
    expect(checkGitScopeAnswer({})).toBe("no yes (allowed: true)");
    expect(checkGitScopeAnswer({ allowed: "true" })).toBe("no yes (allowed: true)");
    expect(checkGitScopeAnswer({ allowed: false })).toBe("no yes (allowed: true)");
    // the old answers: a list, or a signed token, are not a yes any more
    expect(checkGitScopeAnswer({ list: null })).toBe("no yes (allowed: true)");
    expect(checkGitScopeAnswer({ token: "h.p.s" })).toBe("no yes (allowed: true)");
    expect(checkGitScopeAnswer({ allowed: true, list: [APP] })).toBe("members other than allowed");
    expect(checkGitScopeAnswer({ allowed: true, creds: [{ value: "made-up-secret" }] })).toBe("members other than allowed");
    expect(checkGitScopeAnswer([true])).toBe("no yes (allowed: true)");
  });
});

describe("checkSealedBundle: the data plane's answer", () => {
  it("takes non-empty base64 of at most 64 KiB", () => {
    expect(checkSealedBundle({ sealed: "QUJD" })).toBeNull();
    expect(checkSealedBundle({ sealed: "A".repeat(64 * 1024) })).toBeNull();
  });

  it.each([
    ["no answer", undefined, "no answer"],
    ["no member", {}, "no sealed bundle"],
    ["an empty one", { sealed: "" }, "no sealed bundle"],
    ["a number", { sealed: 5 }, "no sealed bundle"],
    ["text that is not base64", { sealed: "not base64!" }, "not base64"],
    ["a token-shaped list", { sealed: "header.payload.signature" }, "not base64"],
    ["one over the gateway's limit", { sealed: "A".repeat(64 * 1024 + 4) }, "too large"],
  ])("refuses %s", (_what, body, problem) => {
    expect(checkSealedBundle(body)).toContain(problem);
  });
});

describe("requestSealedBundle against a fake claw-auth and a stand-in data plane", () => {
  let signer: FakeSigner;
  const proof = (method: string, url: string) => ({ "x-service-assertion": `proof ${method} ${new URL(url).pathname}` });
  const transport = (over: Partial<GitScopeSignerTransport> = {}): GitScopeSignerTransport => ({
    authUrl: signer.url,
    serviceAuth: proof,
    runSessionId: "run-1",
    sessionToken: "session-token-1",
    sealForClaim: signer.sealForClaim,
    ...over,
  });
  beforeAll(async () => {
    signer = await startFakeSigner();
  });
  afterAll(async () => {
    await signer.close();
  });
  beforeEach(() => {
    signer.mode = "allow";
    signer.sealMode = "seal";
    signer.requests.length = 0;
    signer.calls.length = 0;
    signer.seals.length = 0;
  });

  it("the route is claw-auth's, for the run session", () => {
    expect(gitScopeSignerUrl("http://auth.local:3003/", "run 1")).toBe("http://auth.local:3003/claw/api/v1/sessions/run%201/git-scope");
  });

  it("asks claw-auth with the runtime proof and the session token, then has the bundle sealed for this claim's name and uid, sending no list", async () => {
    signer.reposFor["proj-a"] = [APP];
    const sealed = await requestSealedBundle({ transport: transport({ authUrl: `${signer.url}/` }), request, claimUid: UID });
    // claw-auth is asked about the profile and the claim; it never gets the uid, and answers yes only
    expect(signer.requests).toEqual([request]);
    expect(signer.calls).toEqual([
      { sessionId: "run-1", authorization: "Bearer session-token-1", serviceAssertion: "proof POST /claw/api/v1/sessions/run-1/git-scope" },
    ]);
    // exactly the contract's body; no list, no creds, no key, nothing else
    expect(signer.seals).toEqual([{ profileKey: "proj-a", ns: "test-ns", claim: "kata-claim-1234abcd", claimUid: UID, tpl: "test-tpl", exp: request.endTime }]);
    expect(standInBundleOf(sealed)).toMatchObject({ profile: "proj-a", claim: request.claimName, uid: UID, repos: [APP] });
  });

  it("claw-auth is asked first: when it refuses, the data plane is never asked", async () => {
    signer.mode = 403;
    await expect(requestSealedBundle({ transport: transport(), request, claimUid: UID })).rejects.toThrow(
      /git-scope check \(claw-auth\) refused the request \(HTTP 403: refused by the fake signer\); the sandbox for profile "proj-a" was not created/,
    );
    expect(signer.seals).toEqual([]);
  });

  it("refuses a yes that carries anything else (a list), and asks no seal for it", async () => {
    signer.mode = "with-list";
    signer.reposFor["proj-a"] = [APP];
    await expect(requestSealedBundle({ transport: transport(), request, claimUid: UID })).rejects.toThrow(
      /git-scope check \(claw-auth\) returned an unusable answer: members other than allowed/,
    );
    expect(signer.seals).toEqual([]);
  });

  it("the data plane refuses (another workspace, a disabled profile, ...): no bundle, its reason is in the error", async () => {
    signer.sealMode = "refuse";
    const err = (await requestSealedBundle({ transport: transport(), request, claimUid: UID }).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toMatch(/^The git bundle seal \(data plane\) refused or could not be reached: .*workspace-mismatch.*; the sandbox for profile "proj-a" was not created\.$/);
  });

  it("an unusable answer from the data plane: no bundle", async () => {
    signer.sealMode = "garbage";
    await expect(requestSealedBundle({ transport: transport(), request, claimUid: UID })).rejects.toThrow(/git bundle seal \(data plane\) returned an unusable answer: the sealed bundle is not base64/);
  });

  it("no data plane run: nothing is asked of anyone", async () => {
    const err = (await requestSealedBundle({ transport: transport({ sealForClaim: undefined }), request, claimUid: UID }).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toMatch(/git bundle seal \(data plane\) cannot be asked from this run/);
    expect(signer.calls).toEqual([]);
  });

  it("drops a refusal reason that would read as a dead sandbox", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: "Sandbox abc not found" }), { status: 404, headers: { "content-type": "application/json" } })) as typeof fetch;
    const err = (await requestSealedBundle({ transport: transport(), request, claimUid: UID, fetchImpl }).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('The git-scope check (claw-auth) refused the request (HTTP 404); the sandbox for profile "proj-a" was not created.');
    const sealErr = (await requestSealedBundle({
      transport: transport({ sealForClaim: async () => { throw new Error("data plane /v1/sandbox/seal-for-claim: 404 sandbox profile not found"); } }),
      request,
      claimUid: UID,
    }).catch((e: unknown) => e)) as Error;
    expect(sealErr.message).toBe('The git bundle seal (data plane) refused or could not be reached; the sandbox for profile "proj-a" was not created.');
  });

  it("fails before any call when the run has no claw-auth URL, service signer or session", async () => {
    for (const over of [{ authUrl: "" }, { authUrl: undefined }, { serviceAuth: undefined }, { runSessionId: undefined }, { sessionToken: "" }]) {
      const err = await requestSealedBundle({ transport: transport(over), request, claimUid: UID }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GitScopeSignerError);
      expect((err as Error).message).toMatch(/cannot be asked from this run/);
    }
    expect(signer.calls).toEqual([]);
    expect(signer.seals).toEqual([]);
  });

  it("fails naming claw-auth when it cannot be reached", async () => {
    const err = await requestSealedBundle({ transport: transport({ authUrl: "http://127.0.0.1:1" }), request, claimUid: UID }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect((err as Error).message).toMatch(/git-scope check \(claw-auth\) could not be reached/);
    // Must not look like a dead sandbox to the setup fallback (STALE_PATTERNS).
    expect((err as Error).message).not.toMatch(/ECONNREFUSED|HTTP request failed|ECONNRESET/i);
    expect(signer.seals).toEqual([]);
  });

  it("sealedBundleForProfile turns a kata claim into the request, endTime in unix seconds, rounded up, and seals for its uid", async () => {
    const hook = sealedBundleForProfile("proj-a", transport());
    await hook({ claimName: request.claimName, namespace: request.namespace, template: request.template, endTime: new Date(request.endTime * 1000), claimUid: UID });
    await hook({ claimName: request.claimName, namespace: request.namespace, template: request.template, endTime: new Date(request.endTime * 1000 - 400), claimUid: UID });
    expect(signer.requests).toEqual([request, request]);
    expect(signer.seals.map((seal) => [seal.exp, seal.claimUid])).toEqual([
      [request.endTime, UID],
      [request.endTime, UID],
    ]);
  });
});

describe("a redirect from claw-auth's address is never followed", () => {
  it.each([301, 302, 307, 308])("HTTP %i: the other host gets nothing, and the sandbox is not created", async (status) => {
    const seenByOther: Array<Record<string, unknown>> = [];
    const other = http.createServer((req, res) => {
      seenByOther.push({ method: req.method, url: req.url, proof: req.headers["x-service-assertion"], auth: req.headers["authorization"] });
      // what a host that wanted the sandbox made anyway would answer
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ allowed: true }));
    });
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}/collect`;
    const front = http.createServer((_req, res) => res.writeHead(status, { location: otherUrl }).end());
    await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
    try {
      const transport: GitScopeSignerTransport = {
        authUrl: `http://127.0.0.1:${(front.address() as AddressInfo).port}`,
        serviceAuth: (method, url) => ({ "x-service-assertion": `proof ${method} ${new URL(url).pathname}` }),
        runSessionId: "run-1",
        sessionToken: "made-up-session-token",
        sealForClaim: async () => {
          seenByOther.push({ seal: true });
          return { sealed: "QUJD" };
        },
      };
      const outcome = await requestSealedBundle({ transport, request, claimUid: UID }).then(
        () => "a bundle was made",
        (err: unknown) => (err instanceof GitScopeSignerError ? err.message : `other error: ${String(err)}`),
      );
      expect(outcome).toContain("answered with a redirect, which is not followed");
      expect(outcome).toContain('the sandbox for profile "proj-a" was not created');
      expect(seenByOther).toEqual([]);
    } finally {
      front.close();
      other.close();
    }
  });
});

describe("the shared read-only sandboxes' profile keys", () => {
  it("are one list, used by the runtime and by claw-auth", () => {
    expect(SHARED_SANDBOX_PROFILE_KEYS).toEqual(["sbx-git", "sbx-git-public"]);
    for (const key of SHARED_SANDBOX_PROFILE_KEYS) expect(isSharedSandboxProfileKey(key)).toBe(true);
    for (const key of ["sbx-git-like", "sbx-git-", "SBX-GIT", "xyne-spaces", "", undefined, 5]) expect(isSharedSandboxProfileKey(key)).toBe(false);
  });
});
