import { beforeEach, describe, expect, it } from "vitest";
import { checkSealedBundle, GitScopeSignerError, requestSealedBundle, sealedBundleForProfile, type SealForClaimBody } from "./git-scope-signer.js";
import { isSharedSandboxProfileKey, SHARED_SANDBOX_PROFILE_KEYS } from "./shared-profile-keys.js";
import { fakeSigner, standInBundleOf } from "./__tests__/fakes.js";

const NOW = Math.floor(Date.now() / 1000);

const body: SealForClaimBody = { profileKey: "proj-a", ns: "test-ns", claim: "kata-claim-1234abcd", tpl: "test-tpl", exp: NOW + 3600 };
const APP = { repo: "example.test/acme/app", access: "rw" as const };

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
  ])("refuses %s", (_what, answer, problem) => {
    expect(checkSealedBundle(answer)).toContain(problem);
  });
});

describe("requestSealedBundle against a stand-in data plane", () => {
  const signer = fakeSigner();
  beforeEach(() => {
    signer.sealMode = "seal";
    signer.seals.length = 0;
  });

  it("has the bundle signed for this claim, sending no list", async () => {
    signer.reposFor["proj-a"] = [APP];
    const sealed = await requestSealedBundle(signer.sealForClaim, body);
    // exactly the contract's body; no list, no creds, no key, nothing else
    expect(signer.seals).toEqual([body]);
    expect(standInBundleOf(sealed)).toMatchObject({ profile: "proj-a", claim: body.claim, repos: [APP] });
  });

  it("the data plane refuses (another workspace, a disabled profile, ...): no bundle, its reason is in the error", async () => {
    signer.sealMode = "refuse";
    const err = (await requestSealedBundle(signer.sealForClaim, body).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toMatch(/^The git bundle seal \(data plane\) refused or could not be reached: .*workspace-mismatch.*; the sandbox for profile "proj-a" was not created\.$/);
  });

  it("an unusable answer from the data plane: no bundle", async () => {
    signer.sealMode = "garbage";
    await expect(requestSealedBundle(signer.sealForClaim, body)).rejects.toThrow(/git bundle seal \(data plane\) returned an unusable answer: the sealed bundle is not base64/);
  });

  it("no data plane run: no bundle", async () => {
    const err = (await requestSealedBundle(undefined, body).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toMatch(/git bundle seal \(data plane\) cannot be asked from this run/);
  });

  it("drops a refusal reason that would read as a dead sandbox", async () => {
    const refused = async () => { throw new Error("data plane /v1/sandbox/seal-for-claim: 404 sandbox profile not found"); };
    const err = (await requestSealedBundle(refused, body).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('The git bundle seal (data plane) refused or could not be reached; the sandbox for profile "proj-a" was not created.');
  });

  it("sealedBundleForProfile turns a kata claim into the request, its end in unix seconds, rounded up", async () => {
    const hook = sealedBundleForProfile("proj-a", signer.sealForClaim);
    await hook({ claimName: body.claim, namespace: body.ns, template: body.tpl, endTime: new Date(body.exp * 1000) });
    await hook({ claimName: body.claim, namespace: body.ns, template: body.tpl, endTime: new Date(body.exp * 1000 - 400) });
    expect(signer.seals).toEqual([body, body]);
  });
});

describe("the shared read-only sandboxes' profile keys", () => {
  it("are one list, used by the runtime and by claw-auth", () => {
    expect(SHARED_SANDBOX_PROFILE_KEYS).toEqual(["sbx-git", "sbx-git-public"]);
    for (const key of SHARED_SANDBOX_PROFILE_KEYS) expect(isSharedSandboxProfileKey(key)).toBe(true);
    for (const key of ["sbx-git-like", "sbx-git-", "SBX-GIT", "xyne-spaces", "", undefined, 5]) expect(isSharedSandboxProfileKey(key)).toBe(false);
  });
});
