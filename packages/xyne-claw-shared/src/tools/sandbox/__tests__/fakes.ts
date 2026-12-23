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
  metadata: { name: string; namespace: string; annotations?: Record<string, string> };
  spec: { sandboxTemplateRef: { name: string }; lifecycle: { shutdownPolicy: string; shutdownTime: string } };
}

export interface FakeK8s {
  url: string;
  /** Raw bodies of SandboxClaim creates, in order. */
  claimBodies: string[];
  claims(): ClaimBody[];
  /** Writes a kubeconfig for this server and points KUBECONFIG at it. */
  useAsKubeconfig(): void;
  /** Keep serving but let the process exit. */
  unref(): void;
  close(): Promise<void>;
}

export async function startFakeK8s(): Promise<FakeK8s> {
  const claimBodies: string[] = [];
  const stored = new Map<string, unknown>();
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
      stored.set(body.metadata.name, body);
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
  return {
    url,
    claimBodies,
    claims: () => claimBodies.map((raw) => JSON.parse(raw) as ClaimBody),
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

// ── Signer ───────────────────────────────────────────────────────────────────

export interface SignRequestSeen {
  profile: string;
  claimName: string;
  namespace: string;
  template: string;
  endTime: number;
}

export interface FakeSigner {
  url: string;
  kid: string;
  publicKeyPem: string;
  requests: SignRequestSeen[];
  /** Per request: the session id in the path and the two auth headers, as received. */
  calls: { sessionId: string; authorization: string | undefined; serviceAssertion: string | undefined }[];
  /** "sign" signs the request; "other-claim" signs a list for a different claim; a number answers with that HTTP status. */
  mode: "sign" | "other-claim" | number;
  /** claw-auth serves more than the signer on this address: any other request goes here. Return true when answered. */
  otherRoute: ((req: IncomingMessage, body: string, res: ServerResponse) => boolean) | null;
  reposFor: Record<string, GitScopeRepo[]>;
  /**
   * The run's push answer by session id, said with every list and on .../git-scope/may-push; a no signs
   * every repository fetch only. null: this claw-auth says nothing about it and has no may-push route.
   */
  pushAnswer: ((sessionId: string) => { mayPush: boolean; reason?: string }) | null;
  /** Session ids asked about on .../git-scope/may-push. */
  pushAsked: string[];
  close(): Promise<void>;
}

export async function startFakeSigner(): Promise<FakeSigner> {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const signer: FakeSigner = {
    url: "",
    kid: "test-signer-1",
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    requests: [],
    calls: [],
    mode: "sign",
    otherRoute: null,
    reposFor: {},
    pushAnswer: null,
    pushAsked: [],
    close: async () => undefined,
  };
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const asked = /^\/claw\/api\/v1\/sessions\/([^/]+)\/git-scope\/may-push$/.exec(req.url ?? "");
    if (asked && signer.pushAnswer) {
      const sessionId = decodeURIComponent(asked[1]!);
      signer.pushAsked.push(sessionId);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(signer.pushAnswer(sessionId)));
    }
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
    const push = signer.pushAnswer?.(decodeURIComponent(match[1]!));
    const repos = signer.reposFor[body.profile] ?? [];
    const token = signGitScope(
      {
        v: 1,
        claim: signer.mode === "other-claim" ? "kata-claim-00000000" : body.claimName,
        ns: body.namespace,
        tpl: body.template,
        profile: body.profile,
        iat: Math.floor(Date.now() / 1000),
        exp: body.endTime,
        repos: push?.mayPush === false ? repos.map(({ repo }) => ({ repo, access: "r" as const })) : repos,
      },
      privatePem,
      signer.kid,
    );
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ token, ...push }));
  });
  signer.url = await listen(server);
  signer.close = () => close(server);
  return signer;
}
