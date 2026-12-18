import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { KataClient, SEALED_BUNDLE_ANNOTATION } from "./client.js";
import type { GitScopeClaim } from "./types.js";
import { startFakeK8s, type FakeK8s } from "./__tests__/fake-k8s.js";

/** A stand-in for the vault's signed bundle: base64 of made-up bytes, nothing real in it. TEST ONLY. */
const SEALED = Buffer.from("test-only sealed bundle").toString("base64");

let k8s: FakeK8s;

beforeAll(async () => {
  k8s = await startFakeK8s();
});
afterAll(async () => {
  await k8s.close();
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

/** The methods of the requests about claims since index `from`. */
function claimMethods(from: number): string[] {
  return k8s.requests.slice(from).filter((r) => r.path.includes("/sandboxclaims")).map((r) => r.method);
}

describe("createSession with a sealed bundle (fake Kubernetes API)", () => {
  it("the gateway's annotation name, exactly", () => {
    expect(SEALED_BUNDLE_ANNOTATION).toBe("xyne.ai/sealed-credentials");
  });

  it("without sealedBundle sends the claim it always sent: no annotations, only a template and a lifecycle", async () => {
    const before = k8s.claimBodies().length;
    const session = await client().createSession({ template: "tpl-a", namespace: "ns-a", timeoutMs: 120_000 });
    await session.destroy();
    expect(k8s.claimBodies().length).toBe(before + 1);
    const claim = lastClaim();
    expect(Object.keys(claim.metadata)).toEqual(["name", "namespace"]);
    expect(Object.keys(claim.spec)).toEqual(["sandboxTemplateRef", "lifecycle"]);
    expect(claim.metadata.name).toBe(session.claimName);
  });

  it("asks for the bundle before anything is sent to the cluster, then creates the claim with it", async () => {
    const seen: GitScopeClaim[] = [];
    const requestsAtCall: number[] = [];
    const from = k8s.requests.length;
    const t0 = Date.now();
    const session = await client().createSession({
      template: "tpl-b",
      namespace: "ns-b",
      timeoutMs: 90_500,
      sealedBundle: async (claim) => {
        seen.push(claim);
        requestsAtCall.push(k8s.requests.length);
        return SEALED;
      },
    });
    await session.destroy();

    // one call, and the cluster had not been asked anything for this claim: nothing it answers can be in what is signed
    expect(seen).toHaveLength(1);
    expect(requestsAtCall).toEqual([from]);
    const asked = seen[0]!;
    expect(Object.keys(asked).sort()).toEqual(["claimName", "endTime", "namespace", "template"]);
    expect(asked.claimName).toBe(session.claimName);
    expect(asked.namespace).toBe("ns-b");
    expect(asked.template).toBe("tpl-b");
    expect(asked.endTime.getTime()).toBeGreaterThanOrEqual(t0 + 90_500);

    // the create: the claim without git plus that one annotation, never spec.additionalPodMetadata or spec.env
    const claim = lastClaim();
    expect(claim.metadata).toEqual({ name: asked.claimName, namespace: "ns-b", annotations: { [SEALED_BUNDLE_ANNOTATION]: SEALED } });
    expect(Object.keys(claim.spec)).toEqual(["sandboxTemplateRef", "lifecycle"]);
    expect(claim.spec.lifecycle.shutdownTime).toBe(asked.endTime.toISOString());
    expect(claim.spec.sandboxTemplateRef.name).toBe("tpl-b");
  });

  it("never changes a claim: one create, reads, one delete", async () => {
    const from = k8s.requests.length;
    const session = await client().createSession({ sealedBundle: async () => SEALED });
    await session.destroy();
    const methods = claimMethods(from);
    expect(methods[0]).toBe("POST");
    expect(methods.at(-1)).toBe("DELETE");
    expect(new Set(methods.slice(1, -1))).toEqual(new Set(["GET"]));
  });

  it("creates no claim when the hook throws, and passes its error on", async () => {
    const from = k8s.requests.length;
    await expect(
      client().createSession({
        template: "tpl-c",
        sealedBundle: async () => {
          throw new Error("the data plane refused the seal");
        },
      }),
    ).rejects.toThrow("the data plane refused the seal");
    expect(k8s.requests.length).toBe(from);
  });

  it.each([
    ["an empty answer", ""],
    ["text that is not base64", "not base64!"],
    ["a token-shaped list", "header.payload.signature"],
    ["an answer over the gateway's limit", "A".repeat(64 * 1024 + 4)],
    ["no string at all", null],
  ])("creates no claim when the hook gives %s", async (_what, value) => {
    const from = k8s.requests.length;
    await expect(client().createSession({ sealedBundle: async () => value as unknown as string })).rejects.toThrow(/No usable sealed bundle .* the claim was not created/);
    expect(k8s.requests.length).toBe(from);
  });

  it("exec() passes the hook through to its one-shot claim", async () => {
    const sealedBundle = vi.fn(async () => SEALED);
    // The router is unreachable, so the command fails after the claim exists.
    await expect(client().exec("true", { sealedBundle, readyTimeoutMs: 1 })).rejects.toThrow();
    expect(sealedBundle).toHaveBeenCalledTimes(1);
    expect(lastClaim().metadata.annotations).toEqual({ [SEALED_BUNDLE_ANNOTATION]: SEALED });
  });
});
