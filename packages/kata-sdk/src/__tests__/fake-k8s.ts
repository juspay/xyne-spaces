import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CustomObjectsApi, KubeConfig } from "@kubernetes/client-node";

export interface RecordedRequest {
  method: string;
  path: string;
  /** The request's Content-Type header, as sent. */
  contentType: string;
  /** The request body exactly as it arrived. */
  raw: string;
}

/**
 * How the stand-in answers, for the failure tests. Defaults: the API server's own behaviour.
 *   createUid  ok: a new lowercase uid on every created claim (as the API server) · missing: none · bad: not uid-shaped
 *   patch      ok: merge patch applied · refuse: 403, as an admission rule refusing the change · drop-annotation: 200
 *              with the claim as it was · other-uid: 200 with the claim under another uid
 */
export interface FakeK8sBehaviour {
  createUid: "ok" | "missing" | "bad";
  patch: "ok" | "refuse" | "drop-annotation" | "other-uid";
}

/**
 * A local stand-in for the Kubernetes custom-objects API: records every request, accepts SandboxClaim creates (giving
 * each a metadata.uid, refusing a name that exists), applies JSON merge patches (RFC 7386) to a claim (other patch
 * types: 415; a changed uid: 422), binds each claim to a sandbox in its status, and reports every sandbox Ready.
 * TEST ONLY.
 */
export interface FakeK8s {
  url: string;
  requests: RecordedRequest[];
  behaviour: FakeK8sBehaviour;
  /** Raw bodies of SandboxClaim creates, in order. */
  claimBodies(): string[];
  /** The claim as the stand-in holds it now (after patches), or undefined once deleted. */
  storedClaim(name: string): Record<string, unknown> | undefined;
  client(): CustomObjectsApi;
  close(): Promise<void>;
}

const CLAIMS_RE = /^\/apis\/extensions\.agents\.x-k8s\.io\/v1alpha1\/namespaces\/([^/]+)\/sandboxclaims(?:\/([^/?]+))?/;
const SANDBOX_RE = /^\/apis\/agents\.x-k8s\.io\/v1alpha1\/namespaces\/([^/]+)\/sandboxes\/([^/?]+)/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** RFC 7386 JSON merge patch: objects merge, null removes a member, anything else replaces. */
function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isObject(patch)) return patch;
  const out: Record<string, unknown> = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

export async function startFakeK8s(): Promise<FakeK8s> {
  const requests: RecordedRequest[] = [];
  const claims = new Map<string, Record<string, unknown>>();
  const behaviour: FakeK8sBehaviour = { createUid: "ok", patch: "ok" };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const path = req.url ?? "";
      const contentType = String(req.headers["content-type"] ?? "");
      requests.push({ method: req.method ?? "", path, contentType, raw });
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const claim = CLAIMS_RE.exec(path);
      if (claim && req.method === "POST" && !claim[2]) {
        const body = JSON.parse(raw) as { metadata: Record<string, unknown> & { name: string } };
        if (claims.has(body.metadata.name)) return send(409, { kind: "Status", code: 409, reason: "AlreadyExists" });
        const uid = behaviour.createUid === "ok" ? randomUUID() : behaviour.createUid === "bad" ? "NOT-A-UID" : undefined;
        const stored = { ...body, metadata: { ...body.metadata, ...(uid ? { uid } : {}) } };
        claims.set(body.metadata.name, stored);
        return send(201, stored);
      }
      if (claim && req.method === "GET" && claim[2]) {
        const stored = claims.get(claim[2]);
        if (!stored) return send(404, { kind: "Status", code: 404 });
        return send(200, { ...stored, status: { sandbox: { name: `sbx-${claim[2]}` } } });
      }
      if (claim && req.method === "PATCH" && claim[2]) {
        const stored = claims.get(claim[2]);
        if (!stored) return send(404, { kind: "Status", code: 404 });
        if (contentType.split(";")[0]!.trim() !== "application/merge-patch+json") {
          return send(415, { kind: "Status", code: 415, reason: "UnsupportedMediaType" });
        }
        if (behaviour.patch === "refuse") return send(403, { kind: "Status", code: 403, reason: "Forbidden", message: "admission refused" });
        if (behaviour.patch === "drop-annotation") return send(200, stored);
        const merged = mergePatch(stored, JSON.parse(raw)) as Record<string, unknown> & { metadata: Record<string, unknown> };
        if (merged.metadata["uid"] !== (stored["metadata"] as Record<string, unknown>)["uid"]) {
          return send(422, { kind: "Status", code: 422, reason: "Invalid", message: "metadata.uid: field is immutable" });
        }
        claims.set(claim[2], merged);
        if (behaviour.patch === "other-uid") return send(200, { ...merged, metadata: { ...merged.metadata, uid: randomUUID() } });
        return send(200, merged);
      }
      if (claim && req.method === "DELETE" && claim[2]) {
        claims.delete(claim[2]);
        return send(200, { kind: "Status", status: "Success" });
      }
      const sandbox = SANDBOX_RE.exec(path);
      if (sandbox && req.method === "GET") {
        return send(200, { metadata: { name: sandbox[2] }, status: { conditions: [{ type: "Ready", status: "True" }] } });
      }
      send(404, { kind: "Status", code: 404 });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    requests,
    behaviour,
    claimBodies: () =>
      requests.filter((r) => r.method === "POST" && CLAIMS_RE.test(r.path)).map((r) => r.raw),
    storedClaim: (name) => claims.get(name),
    client: () => {
      const kc = new KubeConfig();
      kc.loadFromOptions({
        clusters: [{ name: "fake", server: url, skipTLSVerify: true }],
        users: [{ name: "fake" }],
        contexts: [{ name: "fake", cluster: "fake", user: "fake" }],
        currentContext: "fake",
      });
      return kc.makeApiClient(CustomObjectsApi);
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
