/**
 * Local stand-ins for the services a sandbox creation talks to: the
 * Kubernetes custom-objects API (claims and sandboxes), the sandbox router
 * (commands and jobs), and the git-scope signer (signs real lists with a test
 * key using the library's signGitScope).
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signGitScope, type GitScopeRepo } from "../../../git-scope/token.js";
import { runPush, runRead, type RunPush, type RunRead, type SealForClaim, type SealForClaimRequest } from "../git-scope-signer.js";
import { isSharedSandboxProfileKey } from "../shared-profile-keys.js";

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
  metadata: { name: string; namespace: string; annotations?: Record<string, string>; labels?: Record<string, string> };
  spec: { sandboxTemplateRef: { name: string }; lifecycle: { shutdownPolicy: string; shutdownTime: string } };
}

export interface FakeK8s {
  url: string;
  /** Raw bodies of SandboxClaim creates, in order. */
  claimBodies: string[];
  claims(): ClaimBody[];
  /** When set, a list of claims is empty. */
  hidden: boolean;
  /** A client of this server, for KataClient's `k8sClient`. */
  client(): unknown;
  /** Writes a kubeconfig for this server and points KUBECONFIG at it. */
  useAsKubeconfig(): void;
  /** Keep serving but let the process exit. */
  unref(): void;
  close(): Promise<void>;
}

export async function startFakeK8s(): Promise<FakeK8s> {
  const claimBodies: string[] = [];
  const stored = new Map<string, ClaimBody>();
  const fake = { hidden: false };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const path = req.url ?? "";
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const claim = CLAIMS_RE.exec(path);
    if (claim && req.method === "GET" && !claim[2]) {
      const [label, value] = (new URL(path, "http://k8s.test").searchParams.get("labelSelector") ?? "").split("=");
      const items = [...stored.values()].filter((body) => !fake.hidden && body.metadata.labels?.[label!] === value);
      return send(200, { items: items.map((body) => ({ ...body, status: { sandbox: { name: `sbx-${body.metadata.name}` } } })) });
    }
    if (claim && req.method === "POST" && !claim[2]) {
      claimBodies.push(raw);
      const body = JSON.parse(raw) as ClaimBody;
      stored.set(body.metadata.name, { ...body, metadata: { ...body.metadata, creationTimestamp: new Date().toISOString() } } as ClaimBody);
      return send(201, body);
    }
    if (claim && req.method === "GET" && claim[2]) {
      const body = stored.get(claim[2]);
      if (!body) return send(404, { kind: "Status", code: 404 });
      return send(200, { ...(body as object), status: { sandbox: { name: `sbx-${claim[2]}` } } });
    }
    if (claim && req.method === "DELETE" && claim[2]) {
      stored.delete(claim[2]);
      return send(200, { kind: "Status", status: "Success" });
    }
    const sandbox = SANDBOX_RE.exec(path);
    if (sandbox && req.method === "GET") {
      return send(200, { metadata: { name: sandbox[2] }, status: { conditions: [{ type: "Ready", status: "True" }] } });
    }
    send(404, { kind: "Status", code: 404 });
  });
  const url = await listen(server);
  return Object.assign(fake, {
    url,
    claimBodies,
    claims: () => claimBodies.map((raw) => JSON.parse(raw) as ClaimBody),
    client() {
      type Call = { group: string; version: string; namespace: string; plural: string; name?: string; labelSelector?: string; body?: unknown };
      const send = (method: string) => async ({ group, version, namespace, plural, name, labelSelector, body }: Call): Promise<unknown> => {
        const path = `/apis/${group}/${version}/namespaces/${namespace}/${plural}${name ? `/${name}` : ""}`;
        const query = labelSelector ? `?labelSelector=${encodeURIComponent(labelSelector)}` : "";
        const res = await fetch(`${url}${path}${query}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
        if (!res.ok) throw Object.assign(new Error(`fake Kubernetes: ${res.status}`), { code: res.status });
        return res.json();
      };
      return {
        createNamespacedCustomObject: send("POST"),
        getNamespacedCustomObject: send("GET"),
        listNamespacedCustomObject: send("GET"),
        deleteNamespacedCustomObject: send("DELETE"),
      };
    },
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
  });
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
  | { kind: "file"; sandbox: string; path: string; content: string }
  | { kind: "sealed"; sandbox: string; call: string };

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
  jobStatus: ((job: RouterJob) => { done: boolean; exitCode: number | null; stdout?: string } | undefined) | null;
  /** When set and it returns a result, a command is REALLY run by the test (stdout, stderr, exit code). */
  execute: ((sandbox: string, command: string) => { stdout: string; stderr: string; exit_code: number } | undefined) | null;
  /** The text files in a sandbox, by path. */
  files: Record<string, string>;
  /** While set, no sandbox answers. */
  starting: boolean;
  close(): Promise<void>;
}

export async function startFakeRouter(): Promise<FakeRouter> {
  const jobs: RouterJob[] = [];
  const sent: SentToSandbox[] = [];
  const router: FakeRouter = { url: "", jobs, refuseFetch: null, sharedRepoState: null, sharedRepoFailReason: "", jobStatus: null, execute: null, files: {}, starting: false, sent, stdoutFor: null, close: async () => undefined };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const path = req.url ?? "";
    const sandbox = String(req.headers["x-sandbox-id"] ?? "");
    const send = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (router.starting) {
      res.writeHead(502);
      return res.end("could not connect to the backend sandbox");
    }
    if (req.method === "GET" && path === "/") return send({ ok: true });
    if (req.method === "POST" && path === "/read") {
      const content = router.files[(JSON.parse(raw) as { path: string }).path];
      if (content !== undefined) return send({ content: Buffer.from(content).toString("base64"), encoding: "base64" });
    }
    if (req.method === "POST" && path === "/write") {
      const file = JSON.parse(raw) as { path: string; content: string; encoding?: string };
      const content = file.encoding === "base64" ? Buffer.from(file.content, "base64").toString("utf8") : file.content;
      sent.push({ kind: "file", sandbox, path: file.path, content });
      return send({ ok: true });
    }
    if (req.method === "POST" && path === "/sealed/tool") {
      sent.push({ kind: "sealed", sandbox, call: (JSON.parse(raw) as { call: string }).call });
      return send({ answer: "sealed answer" });
    }
    if (req.method === "POST" && path === "/execute") {
      const { command } = JSON.parse(raw) as { command: string };
      // kata-sdk's own note that the sandbox is in use
      if (command.startsWith("touch /tmp/.sandbox-last-used")) return send({ stdout: "", stderr: "", exit_code: 0 });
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
      return send({ done: status?.done ?? true, stdout: status?.stdout ?? "", stderr: j.stderr, exitCode: status ? status.exitCode : j.exitCode });
    }
    res.writeHead(404);
    res.end("not found");
  });
  router.url = await listen(server);
  router.close = () => close(server);
  return router;
}

// ── Signer ───────────────────────────────────────────────────────────────────

/** The data plane and the vault behind it, as a run's tools reach them (ToolExecutionContext push, read, sealForClaim). */
export interface FakeSigner {
  kid: string;
  publicKeyPem: string;
  requests: SealForClaimRequest[];
  /** "sign" signs the request; "other-claim" signs a list for a different claim; an Error is what the call fails with. */
  mode: "sign" | "other-claim" | Error;
  /** The vault's own copy of each built-in's repositories; any other profile is refused, as the vault does. */
  reposFor: Record<string, GitScopeRepo[]>;
  /** The run's push answer by session id; a no signs every repository fetch only. null: may-push fails. */
  pushAnswer: ((sessionId: string) => { mayPush: boolean; reason?: string }) | null;
  /** Session ids asked about with may-push. */
  pushAsked: string[];
  /** The run's read answer by session id; a no has no list of repositories signed. null: may-read fails. */
  readAnswer: ((sessionId: string) => { mayRead: boolean; reason?: string }) | null;
  /** The org of a run by session id: its lists name it, and may-read compares it. */
  orgOf: (sessionId: string) => string;
  /** Session ids asked about with may-read. */
  readAsked: string[];
  forRun(sessionId: string): { push: RunPush; read: RunRead; sealForClaim: SealForClaim };
}

export function fakeSigner(): FakeSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const signer: FakeSigner = {
    kid: "test-signer-1",
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    requests: [],
    mode: "sign",
    reposFor: {},
    pushAnswer: () => ({ mayPush: true }),
    pushAsked: [],
    readAnswer: () => ({ mayRead: true }),
    orgOf: () => "org-1",
    readAsked: [],
    forRun: (sessionId) => ({
      push: runPush(sessionId, async () => {
        signer.pushAsked.push(sessionId);
        if (!signer.pushAnswer) throw new Error("no answer from the fake data plane");
        return signer.pushAnswer(sessionId);
      }),
      read: runRead(sessionId, async (org) => {
        signer.readAsked.push(sessionId);
        if (!signer.readAnswer) throw new Error("no answer from the fake data plane");
        return org === signer.orgOf(sessionId) ? signer.readAnswer(sessionId) : { mayRead: false, reason: "other-org" };
      }),
      sealForClaim: async (request) => {
        signer.requests.push(request);
        if (signer.mode instanceof Error) throw signer.mode;
        const repos = signer.reposFor[request.profileKey];
        if (!repos) throw new Error(`data plane /v1/sandbox/seal-for-claim: 403 not-built-in: the vault has no profile "${request.profileKey}"`);
        const read = signer.readAnswer?.(sessionId) ?? { mayRead: false, reason: "not-listed" };
        if (repos.length > 0 && !read.mayRead) throw new Error(`data plane /v1/sandbox/seal-for-claim: 403 read-not-allowed: ${read.reason}`);
        const push = signer.pushAnswer?.(sessionId) ?? { mayPush: false };
        const token = signGitScope(
          {
            v: 2,
            org: signer.orgOf(sessionId),
            claim: signer.mode === "other-claim" ? "kata-claim-00000000" : request.claim,
            ns: request.ns,
            tpl: request.tpl,
            profile: request.profileKey,
            iat: Math.floor(Date.now() / 1000),
            exp: request.exp,
            repos: push.mayPush && !isSharedSandboxProfileKey(request.profileKey) ? repos : repos.map(({ repo }) => ({ repo, access: "r" as const })),
          },
          privatePem,
          signer.kid,
        );
        return { token, ...push };
      },
    }),
  };
  return signer;
}
