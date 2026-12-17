/**
 * Local stand-ins for the services a sandbox creation talks to: the
 * Kubernetes custom-objects API (claims and sandboxes: a uid on create, JSON
 * merge patches, deletes), the sandbox router (commands and jobs), claw-auth's
 * claim check (yes or a refusal), and a TEST ONLY stand-in for the data
 * plane's seal-for-claim (base64 of plain JSON, as the real one; but with no signature).
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitScopeRepo } from "../../../git-scope/token.js";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

// ── Kubernetes ───────────────────────────────────────────────────────────────

const CLAIMS_RE = /^\/apis\/extensions\.agents\.x-k8s\.io\/v1alpha1\/namespaces\/([^/]+)\/sandboxclaims(?:\/([^/?]+))?/;
const SANDBOX_RE = /^\/apis\/agents\.x-k8s\.io\/v1alpha1\/namespaces\/([^/]+)\/sandboxes\/([^/?]+)/;

export interface ClaimBody {
  metadata: { name: string; namespace: string; uid?: string; annotations?: Record<string, string> };
  spec: { sandboxTemplateRef: { name: string }; lifecycle: { shutdownPolicy: string; shutdownTime: string } };
}

export interface FakeK8s {
  url: string;
  /** Raw bodies of SandboxClaim creates, in order. */
  claimBodies: string[];
  /** Every claim created, in order, as it is now or was when deleted (patches applied). */
  claims(): ClaimBody[];
  /** Claim patches as they arrived: the claim's name, the Content-Type and the raw body. */
  patches: { name: string; contentType: string; raw: string }[];
  /** Names of the claims deleted, in order. */
  deleted: string[];
  /** Writes a kubeconfig for this server and points KUBECONFIG at it. */
  useAsKubeconfig(): void;
  /** Keep serving but let the process exit. */
  unref(): void;
  close(): Promise<void>;
}

export async function startFakeK8s(): Promise<FakeK8s> {
  const claimBodies: string[] = [];
  const stored = new Map<string, ClaimBody>();
  // every claim created, by name, as last seen (kept after a delete)
  const seen = new Map<string, ClaimBody>();
  const patches: FakeK8s["patches"] = [];
  const deleted: string[] = [];
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  // RFC 7386, as the API server applies application/merge-patch+json
  const mergePatch = (target: unknown, patch: unknown): unknown => {
    if (!isObject(patch)) return patch;
    const out: Record<string, unknown> = isObject(target) ? { ...target } : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete out[key];
      else out[key] = mergePatch(out[key], value);
    }
    return out;
  };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const path = req.url ?? "";
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const claim = CLAIMS_RE.exec(path);
    if (claim && req.method === "POST" && !claim[2]) {
      claimBodies.push(raw);
      const body = JSON.parse(raw) as ClaimBody;
      if (stored.has(body.metadata.name)) return send(409, { kind: "Status", code: 409, reason: "AlreadyExists" });
      const created = { ...body, metadata: { ...body.metadata, uid: randomUUID() } };
      stored.set(body.metadata.name, created);
      seen.set(body.metadata.name, created);
      return send(201, created);
    }
    if (claim && req.method === "PATCH" && claim[2]) {
      const contentType = String(req.headers["content-type"] ?? "");
      patches.push({ name: claim[2], contentType, raw });
      const body = stored.get(claim[2]);
      if (!body) return send(404, { kind: "Status", code: 404 });
      if (contentType.split(";")[0]!.trim() !== "application/merge-patch+json") return send(415, { kind: "Status", code: 415 });
      const merged = mergePatch(body, JSON.parse(raw)) as ClaimBody;
      if (merged.metadata.uid !== body.metadata.uid) return send(422, { kind: "Status", code: 422, message: "metadata.uid: field is immutable" });
      stored.set(claim[2], merged);
      seen.set(claim[2], merged);
      return send(200, merged);
    }
    if (claim && req.method === "GET" && claim[2]) {
      const body = stored.get(claim[2]);
      if (!body) return send(404, { kind: "Status", code: 404 });
      return send(200, { ...(body as object), status: { sandbox: { name: `sbx-${claim[2]}` } } });
    }
    if (claim && req.method === "DELETE" && claim[2]) {
      if (stored.delete(claim[2])) deleted.push(claim[2]);
      return send(200, { kind: "Status", status: "Success" });
    }
    const sandbox = SANDBOX_RE.exec(path);
    if (sandbox && req.method === "GET") {
      return send(200, { metadata: { name: sandbox[2] }, status: { conditions: [{ type: "Ready", status: "True" }] } });
    }
    send(404, { kind: "Status", code: 404 });
  });
  const url = await listen(server);
  return {
    url,
    claimBodies,
    claims: () => claimBodies.map((raw) => seen.get((JSON.parse(raw) as ClaimBody).metadata.name)!),
    patches,
    deleted,
    useAsKubeconfig() {
      const dir = mkdtempSync(join(tmpdir(), "fake-kube-"));
      const file = join(dir, "config");
      writeFileSync(
        file,
        [
          "apiVersion: v1",
          "kind: Config",
          "clusters:",
          "- name: fake",
          "  cluster:",
          `    server: ${url}`,
          "    insecure-skip-tls-verify: true",
          "users:",
          "- name: fake",
          "  user: {}",
          "contexts:",
          "- name: fake",
          "  context: {cluster: fake, user: fake}",
          "current-context: fake",
          "",
        ].join("\n"),
      );
      process.env["KUBECONFIG"] = file;
    },
    unref: () => {
      server.unref();
    },
    close: () => close(server),
  };
}

// ── Sandbox router ───────────────────────────────────────────────────────────

export interface RouterJob {
  sandbox: string;
  command: string;
  exitCode: number;
  stderr: string;
}

/** One thing the runtime sent into a sandbox: a command it ran, or a file it wrote (content decoded). */
export type SentToSandbox =
  | { kind: "command"; sandbox: string; command: string }
  | { kind: "file"; sandbox: string; path: string; content: string };

export interface FakeRouter {
  url: string;
  jobs: RouterJob[];
  /** Every command run and every file written, in order. */
  sent: SentToSandbox[];
  /** stdout for a command; undefined keeps the default answer. */
  stdoutFor: ((command: string) => string | undefined) | null;
  /** When set, every detached job running `git fetch` (and containing `match`, if given) ends with this exit code and stderr. */
  refuseFetch: { exitCode: number; stderr: string; match?: string } | null;
  /**
   * A shared read-only sandbox's answer to "is this repository cloned yet" (shared-sandbox.ts).
   * Unset: "waiting" until a clone pass was started in that sandbox, "ready" from then on.
   */
  sharedRepoState: ((sandbox: string, command: string) => "ready" | "failed" | "waiting" | "no-script") | null;
  /** What a failed repository's failed mark holds: the last line git printed. */
  sharedRepoFailReason: string;
  /** When set, a detached job gets this answer while it is polled (default: done, with the job's exit code). */
  jobStatus: ((job: RouterJob) => { done: boolean; exitCode: number | null } | undefined) | null;
  /** When set and it returns a result, a command is REALLY run by the test (stdout, stderr, exit code). */
  execute: ((sandbox: string, command: string) => { stdout: string; stderr: string; exit_code: number } | undefined) | null;
  close(): Promise<void>;
}

export async function startFakeRouter(): Promise<FakeRouter> {
  const jobs: RouterJob[] = [];
  const sent: SentToSandbox[] = [];
  const router: FakeRouter = { url: "", jobs, refuseFetch: null, sharedRepoState: null, sharedRepoFailReason: "", jobStatus: null, execute: null, sent, stdoutFor: null, close: async () => undefined };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const path = req.url ?? "";
    const sandbox = String(req.headers["x-sandbox-id"] ?? "");
    const send = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && path === "/") return send({ ok: true });
    if (req.method === "POST" && path === "/write") {
      const file = JSON.parse(raw) as { path: string; content: string; encoding?: string };
      const content = file.encoding === "base64" ? Buffer.from(file.content, "base64").toString("utf8") : file.content;
      sent.push({ kind: "file", sandbox, path: file.path, content });
      return send({ ok: true });
    }
    if (req.method === "POST" && path === "/execute") {
      const { command } = JSON.parse(raw) as { command: string };
      sent.push({ kind: "command", sandbox, command });
      const real = router.execute?.(sandbox, command);
      if (real) return send(real);
      // "is this repository cloned yet" in a shared read-only sandbox
      if (command.includes("/.sbx-git-ready/") && /echo "?ready/.test(command)) {
        const started = jobs.some((j) => j.sandbox === sandbox && j.command.includes("clone-repos.sh"));
        const state = router.sharedRepoState ? router.sharedRepoState(sandbox, command) : started ? "ready" : "waiting";
        // "failed" is followed by the last line of the repository's failed mark, as the real look prints it
        return send({ stdout: state === "failed" ? `failed\n${router.sharedRepoFailReason}\n` : `${state}\n`, stderr: "", exit_code: 0 });
      }
      const stdout = router.stdoutFor?.(command);
      if (stdout !== undefined) return send({ stdout, stderr: "", exit_code: 0 });
      if (command.includes("test -d") && command.includes("echo present")) return send({ stdout: "present\n", stderr: "", exit_code: 0 });
      if (command.includes("echo current || echo stale")) return send({ stdout: "stale\n", stderr: "", exit_code: 0 });
      return send({ stdout: "", stderr: "", exit_code: 0 });
    }
    if (req.method === "POST" && path === "/execute/detached") {
      const { command } = JSON.parse(raw) as { command: string };
      sent.push({ kind: "command", sandbox, command });
      const rule = router.refuseFetch;
      const refused = rule && command.includes("git fetch") && (!rule.match || command.includes(rule.match)) ? rule : null;
      jobs.push({ sandbox, command, exitCode: refused?.exitCode ?? 0, stderr: refused?.stderr ?? "" });
      return send({ jobId: `job-${jobs.length - 1}` });
    }
    const job = /^\/jobs\/job-(\d+)$/.exec(path);
    if (req.method === "GET" && job) {
      const j = jobs[Number(job[1])]!;
      const status = router.jobStatus?.(j);
      return send({ done: status?.done ?? true, stdout: "", stderr: j.stderr, exitCode: status ? status.exitCode : j.exitCode });
    }
    res.writeHead(404);
    res.end("not found");
  });
  router.url = await listen(server);
  router.close = () => close(server);
  return router;
}

// ── claw-auth's claim check, and the data plane's seal-for-claim ───────────────

export interface SignRequestSeen {
  profile: string;
  claimName: string;
  namespace: string;
  template: string;
  endTime: number;
}

/**
 * What the TEST ONLY stand-in returns, base64 of this JSON, for a test to read which list the data plane was asked
 * for. The vault's own has its signature and its times too, and the git gateway takes no list without them.
 */
export interface StandInBundle {
  ns: string;
  claim: string;
  uid: string;
  tpl: string;
  profile: string;
  exp: number;
  repos: GitScopeRepo[];
}

export interface FakeSigner {
  url: string;
  requests: SignRequestSeen[];
  /** Per request: the session id in the path and the two auth headers, as received. */
  calls: { sessionId: string; authorization: string | undefined; serviceAssertion: string | undefined }[];
  /**
   * claw-auth's answer. "allow": { allowed: true }; "with-list": a yes that also carries a list (claw-auth sends
   * none: refused); a number: that HTTP status.
   */
  mode: "allow" | "with-list" | number;
  /** claw-auth serves more than the signer on this address: any other request goes here. Return true when answered. */
  otherRoute: ((req: IncomingMessage, body: string, res: ServerResponse) => boolean) | null;
  /** The repos the vault stand-in reads for each profile (the real vault: its own copy for a built-in, else the row). */
  reposFor: Record<string, GitScopeRepo[]>;
  /** The data plane stand-in: the seal-for-claim bodies it got, in order. */
  seals: SealForClaimBodySeen[];
  /** "seal": answers a stand-in bundle; "refuse": rejects as a refused call; "garbage": answers something unusable. */
  sealMode: "seal" | "refuse" | "garbage";
  /** The context's sealForClaim: the data plane stand-in. */
  sealForClaim: (body: SealForClaimBodySeen) => Promise<unknown>;
  close(): Promise<void>;
}

export interface SealForClaimBodySeen {
  profileKey: string;
  ns: string;
  claim: string;
  claimUid: string;
  tpl: string;
  exp: number;
}

/** Reads a claim's sealed-bundle annotation made by the stand-in; undefined when the claim has none. */
export function standInBundleOf(annotation: string | undefined): StandInBundle | undefined {
  return annotation === undefined ? undefined : (JSON.parse(Buffer.from(annotation, "base64").toString("utf8")) as StandInBundle);
}

export async function startFakeSigner(): Promise<FakeSigner> {
  const signer: FakeSigner = {
    url: "",
    requests: [],
    calls: [],
    mode: "allow",
    otherRoute: null,
    reposFor: {},
    seals: [],
    sealMode: "seal",
    sealForClaim: async (body) => {
      signer.seals.push(structuredClone(body));
      if (signer.sealMode === "refuse") throw new Error("data plane /v1/sandbox/seal-for-claim: 403 workspace-mismatch: the run's workspace (ws) must be the profile's");
      if (signer.sealMode === "garbage") return { sealed: "not base64!" };
      // the vault reads every profile's repos itself; the stand-in from reposFor
      const bundle: StandInBundle = { ns: body.ns, claim: body.claim, uid: body.claimUid, tpl: body.tpl, profile: body.profileKey, exp: body.exp, repos: signer.reposFor[body.profileKey] ?? [] };
      return { sealed: Buffer.from(JSON.stringify(bundle), "utf8").toString("base64") };
    },
    close: async () => undefined,
  };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    // The claw-auth route: POST /claw/api/v1/sessions/<runSessionId>/git-scope.
    const match = /^\/claw\/api\/v1\/sessions\/([^/]+)\/git-scope$/.exec(req.url ?? "");
    if (req.method !== "POST" || !match) {
      if (signer.otherRoute?.(req, raw, res)) return;
      res.writeHead(404);
      return res.end();
    }
    const header = (name: string) => (typeof req.headers[name] === "string" ? (req.headers[name] as string) : undefined);
    signer.calls.push({ sessionId: decodeURIComponent(match[1]!), authorization: header("authorization"), serviceAssertion: header("x-service-assertion") });
    const body = JSON.parse(raw) as SignRequestSeen;
    signer.requests.push(body);
    if (typeof signer.mode === "number") {
      res.writeHead(signer.mode, { "content-type": "application/json" });
      return res.end(JSON.stringify({ success: false, error: "refused by the fake signer" }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(signer.mode === "with-list" ? { allowed: true, list: signer.reposFor[body.profile] ?? [] } : { allowed: true }));
  });
  signer.url = await listen(server);
  signer.close = () => close(server);
  return signer;
}
