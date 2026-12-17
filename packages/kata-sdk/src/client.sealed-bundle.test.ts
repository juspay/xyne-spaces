import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { KataClient, SEALED_BUNDLE_ANNOTATION } from "./client.js";
import type { GitScopeClaim } from "./types.js";
import { startFakeK8s, type FakeK8s, type RecordedRequest } from "./__tests__/fake-k8s.js";

/** A stand-in for the vault's signed bundle: base64 of made-up bytes, nothing real in it. TEST ONLY. */
const SEALED = Buffer.from("test-only sealed bundle").toString("base64");
const UID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let k8s: FakeK8s;

beforeAll(async () => {
  k8s = await startFakeK8s();
});
afterAll(async () => {
  await k8s.close();
});
afterEach(() => {
  k8s.behaviour.createUid = "ok";
  k8s.behaviour.patch = "ok";
});

function client(): KataClient {
  return new KataClient({ routerUrl: "http://router.invalid", minCreateSpacingMs: 0, k8sClient: k8s.client() });
}

type ClaimBody = {
  metadata: { name: string; namespace: string; annotations?: Record<string, string> };
  spec: { sandboxTemplateRef: { name: string }; lifecycle: { shutdownPolicy: string; shutdownTime: string } };
};

function lastClaim(): ClaimBody {
  const bodies = k8s.claimBodies();
  return JSON.parse(bodies[bodies.length - 1]!);
}

/** The requests about claim `name` since index `from`, as "METHOD" or "METHOD sub" for sandboxes. */
function claimCalls(from: number, name: string): RecordedRequest[] {
  return k8s.requests.slice(from).filter((r) => r.path.includes(`/sandboxclaims/${name}`) || (r.method === "POST" && r.path.endsWith("/sandboxclaims") && JSON.parse(r.raw).metadata.name === name));
}

function onlyCreateThenDelete(from: number, name: string): void {
  expect(claimCalls(from, name).map((r) => r.method)).toEqual(["POST", "DELETE"]);
  expect(k8s.storedClaim(name)).toBeUndefined();
}

/** Runs createSession with a hook that records the claim it was asked for; returns that claim's name. */
async function failingStart(hook: (claim: GitScopeClaim) => Promise<string>, error: RegExp | string): Promise<{ name: string; from: number }> {
  const from = k8s.requests.length;
  let name = "";
  await expect(
    client().createSession({
      sealedBundle: async (claim) => {
        name = claim.claimName;
        return hook(claim);
      },
    }),
  ).rejects.toThrow(error);
  if (!name) name = lastClaim().metadata.name;
  return { name, from };
}

describe("createSession with a sealed bundle (fake Kubernetes API)", () => {
  it("the gateway's annotation name, exactly", () => {
    expect(SEALED_BUNDLE_ANNOTATION).toBe("xyne.ai/sealed-credentials");
  });

  it("without sealedBundle sends the claim it always sent: no annotations, no patch, only a template and a lifecycle", async () => {
    const from = k8s.requests.length;
    const session = await client().createSession({ template: "tpl-a", namespace: "ns-a", timeoutMs: 120_000 });
    await session.destroy();
    const claim = lastClaim();
    expect(Object.keys(claim.metadata)).toEqual(["name", "namespace"]);
    expect(Object.keys(claim.spec)).toEqual(["sandboxTemplateRef", "lifecycle"]);
    expect(claim.metadata.name).toBe(session.claimName);
    expect(k8s.requests.slice(from).some((r) => r.method === "PATCH")).toBe(false);
  });

  it("creates the claim without the bundle, asks for it with the claim's uid, adds it by a merge patch of that one annotation, then waits", async () => {
    const seen: GitScopeClaim[] = [];
    const callsAtHook: string[][] = [];
    const from = k8s.requests.length;
    const t0 = Date.now();
    const session = await client().createSession({
      template: "tpl-b",
      namespace: "ns-b",
      timeoutMs: 90_500,
      sealedBundle: async (claim) => {
        seen.push(claim);
        callsAtHook.push(claimCalls(from, claim.claimName).map((r) => r.method));
        return SEALED;
      },
    });
    const name = session.claimName;
    const stored = k8s.storedClaim(name) as { metadata: { uid: string; annotations: Record<string, string> } };
    await session.destroy();

    // the create: exactly the claim without git, never spec.additionalPodMetadata or spec.env
    const created = lastClaim();
    expect(created.metadata).toEqual({ name, namespace: "ns-b" });
    expect(Object.keys(created.spec)).toEqual(["sandboxTemplateRef", "lifecycle"]);
    expect(created.spec.sandboxTemplateRef.name).toBe("tpl-b");

    // the hook: once, after the create and before anything else about the claim, with the uid the create returned
    expect(seen).toHaveLength(1);
    expect(callsAtHook[0]).toEqual(["POST"]);
    const asked = seen[0]!;
    expect(asked.claimName).toBe(name);
    expect(asked.namespace).toBe("ns-b");
    expect(asked.template).toBe("tpl-b");
    expect(asked.claimUid).toMatch(UID_RE);
    expect(asked.claimUid).toBe(stored.metadata.uid);
    expect(asked.endTime.getTime()).toBeGreaterThanOrEqual(t0 + 90_500);
    expect(created.spec.lifecycle.shutdownTime).toBe(asked.endTime.toISOString());

    // then the patch, before any wait: a merge patch of the one annotation, nothing else
    const calls = claimCalls(from, name);
    expect(calls.map((r) => r.method).slice(0, 3)).toEqual(["POST", "PATCH", "GET"]);
    const patch = calls[1]!;
    expect(patch.contentType).toBe("application/merge-patch+json");
    expect(JSON.parse(patch.raw)).toEqual({ metadata: { annotations: { "xyne.ai/sealed-credentials": SEALED } } });
    expect(stored.metadata.annotations).toEqual({ [SEALED_BUNDLE_ANNOTATION]: SEALED });
  });

  it("the hook throws: the claim is deleted, nothing is patched or waited for, and its error is passed on", async () => {
    const { name, from } = await failingStart(async () => {
      throw new Error("the data plane refused the seal");
    }, "the data plane refused the seal");
    onlyCreateThenDelete(from, name);
  });

  it.each([
    ["an empty answer", ""],
    ["text that is not base64", "not base64!"],
    ["a token-shaped list", "header.payload.signature"],
    ["an answer over the gateway's limit", "A".repeat(64 * 1024 + 4)],
    ["no string at all", null],
  ])("the hook gives %s: the claim is deleted and never patched", async (_what, value) => {
    const { name, from } = await failingStart(async () => value as unknown as string, /No usable sealed bundle/);
    onlyCreateThenDelete(from, name);
  });

  it.each([
    ["no uid", "missing"],
    ["a value that is not a uid", "bad"],
  ] as const)("the create answers with %s: the hook is never asked and the claim is deleted", async (_what, mode) => {
    k8s.behaviour.createUid = mode;
    const hook = vi.fn(async () => SEALED);
    const from = k8s.requests.length;
    await expect(client().createSession({ sealedBundle: hook })).rejects.toThrow(/without a usable metadata.uid/);
    expect(hook).not.toHaveBeenCalled();
    onlyCreateThenDelete(from, lastClaim().metadata.name);
  });

  it("the patch is refused (an admission rule): the claim is deleted and no sandbox is waited for", async () => {
    k8s.behaviour.patch = "refuse";
    const { name, from } = await failingStart(async () => SEALED, /./);
    expect(claimCalls(from, name).map((r) => r.method)).toEqual(["POST", "PATCH", "DELETE"]);
    expect(k8s.storedClaim(name)).toBeUndefined();
  });

  it.each([
    ["the claim without the bundle", "drop-annotation"],
    ["a claim of another uid", "other-uid"],
  ] as const)("the patch answers with %s: the claim is deleted and no sandbox is waited for", async (_what, mode) => {
    k8s.behaviour.patch = mode;
    const { name, from } = await failingStart(async () => SEALED, /does not carry its sealed bundle/);
    expect(claimCalls(from, name).map((r) => r.method)).toEqual(["POST", "PATCH", "DELETE"]);
    expect(k8s.storedClaim(name)).toBeUndefined();
  });

  it("exec() passes the hook through to its one-shot claim", async () => {
    const sealedBundle = vi.fn(async () => SEALED);
    // The router is unreachable, so the command fails after the claim exists.
    await expect(client().exec("true", { sealedBundle, readyTimeoutMs: 1 })).rejects.toThrow();
    expect(sealedBundle).toHaveBeenCalledTimes(1);
    const patch = k8s.requests.filter((r) => r.method === "PATCH").at(-1)!;
    expect(JSON.parse(patch.raw)).toEqual({ metadata: { annotations: { [SEALED_BUNDLE_ANNOTATION]: SEALED } } });
  });
});
