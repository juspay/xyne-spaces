import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateEnvironmentFiles, generatedObjects } from "./generate.js";
import { TEST_CLUSTER, TEST_LISTS, testBuildNote, testSettings } from "./test-fixtures.js";

/**
 * Runs the two scripts of a generated builder for real, with bash and git, on a
 * folder that stands in for the disk. Only the gateway is replaced: a small HTTPS
 * server on this machine, with a certificate from a CA made for the test, that
 * hands each request to git's own http backend. Needs git and openssl.
 */
let root = "";
let disk = "";
let gateway: Server;
/** What the stand-in gateway was asked for, path and query. */
let asked: string[] = [];
/** How many of the next connections the gateway closes at once, as a pod's network does in its first moment. */
let closedFor = 0;
/** When set, the gateway answers every request with a redirect to here. */
let redirectTo = "";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env["PATH"], HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

function repository(path: string, branch: string, files: Record<string, string>): void {
  const work = mkdtempSync(join(root, "work-"));
  git(work, "init", "-q", "-b", branch, ".");
  for (const [name, content] of Object.entries(files)) writeFileSync(join(work, name), content);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "first");
  mkdirSync(join(root, "remote", path, ".."), { recursive: true });
  git(root, "clone", "-q", "--bare", work, join(root, "remote", path));
}

/** A CA and a certificate it signed for 127.0.0.1, as the gateway has for its own address. */
function certificate(name: string): { ca: string; key: string; cert: string } {
  const at = (file: string): string => join(root, `${name}-${file}`);
  const openssl = (...args: string[]): void => void execFileSync("openssl", args, { cwd: root, stdio: "ignore" });
  writeFileSync(at("ext"), "basicConstraints=critical,CA:FALSE\nsubjectAltName=IP:127.0.0.1\n");
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}-ca`, "-keyout", at("ca.key"), "-out", at("ca.crt"));
  openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=git-gateway", "-keyout", at("tls.key"), "-out", at("tls.csr"));
  openssl("x509", "-req", "-days", "2", "-in", at("tls.csr"), "-CA", at("ca.crt"), "-CAkey", at("ca.key"), "-CAcreateserial", "-extfile", at("ext"), "-out", at("tls.crt"));
  return { ca: readFileSync(at("ca.crt"), "utf8"), key: readFileSync(at("tls.key"), "utf8"), cert: readFileSync(at("tls.crt"), "utf8") };
}

/** git's own server side, one process per request (the CGI way: headers, a blank line, the body). */
function startGateway(): Promise<Server> {
  const { ca, key, cert } = certificate("gateway");
  mkdirSync(join(root, "ca"), { recursive: true });
  writeFileSync(join(root, "ca", "ca.crt"), ca);
  const server = createServer({ key, cert }, (request, response) => {
    asked.push(request.url ?? "");
    if (redirectTo) return void response.writeHead(302, { location: redirectTo + request.url }).end();
    const [path = "", query = ""] = (request.url ?? "").split("?");
    const backend = spawn("git", ["http-backend"], {
      env: {
        PATH: process.env["PATH"],
        GIT_PROJECT_ROOT: join(root, "remote"),
        GIT_HTTP_EXPORT_ALL: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        HOME: root,
        PATH_INFO: path,
        QUERY_STRING: query,
        REQUEST_METHOD: request.method ?? "GET",
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        HTTP_CONTENT_ENCODING: String(request.headers["content-encoding"] ?? ""),
        GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
      },
    });
    request.pipe(backend.stdin);
    const chunks: Buffer[] = [];
    backend.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    backend.on("close", () => {
      const all = Buffer.concat(chunks);
      const end = all.indexOf("\r\n\r\n");
      const headers = all.subarray(0, end).toString("latin1").split("\r\n").map((line) => line.split(/: (.*)/s) as [string, string]);
      response.statusCode = Number(headers.find(([name]) => name === "Status")?.[1]?.slice(0, 3) ?? 200);
      for (const [name, value] of headers) if (name !== "Status") response.setHeader(name, value);
      response.end(all.subarray(end + 4));
    });
  });
  server.on("connection", (socket) => {
    if (closedFor > 0) {
      closedFor -= 1;
      socket.destroy();
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function run(step: "clone" | "build", extraBuildCommands?: string): Promise<{ status: number | null; output: string }> {
  const settings = testSettings(extraBuildCommands === undefined ? {} : { extraBuildCommands });
  const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, requestId: "req-1", proxyPort: 3200, buildNote: testBuildNote(settings) });
  const job = generatedObjects(set).find((entry) => entry.object["kind"] === "Job")!.object as Record<string, any>;
  const pod = job["spec"].template.spec;
  const container = step === "clone" ? pod.initContainers[0] : pod.containers[0];
  const { gitGateway } = TEST_CLUSTER.services;
  const env: Record<string, string> = {};
  for (const variable of container.env as Array<{ name: string; value: string }>) {
    if (/proxy/i.test(variable.name)) continue;
    env[variable.name] = variable.value
      // what Kubernetes does with a value: "$$" is one "$"
      .replace(/\$\$/g, "$")
      .replaceAll(`https://${gitGateway.address}/`, `https://127.0.0.1:${(gateway.address() as AddressInfo).port}/`);
  }
  const script = (container.command[2] as string)
    .replaceAll("/home/nixuser/workspace", disk)
    .replaceAll("/home/nixuser", join(root, "home"))
    .replaceAll("/tmp/clone-home", join(root, "clone-home"))
    .replaceAll("/etc/git-gateway-ca", join(root, "ca"))
    // the pause between two tries
    .replace('sleep "$wait"', ":");
  return new Promise((resolve) => {
    const child = spawn("bash", ["-c", script], { env: { ...env, PATH: process.env["PATH"], GIT_CONFIG_NOSYSTEM: "1" } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("close", (status) => resolve({ status, output }));
  });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "builder-scripts-"));
  disk = join(root, "disk");
  asked = [];
  redirectTo = "";
  closedFor = 0;
  for (const dir of ["disk", "home"]) mkdirSync(join(root, dir), { recursive: true });
  repository("git.example.net/acme/web.git", "main", { "README.md": "web", ".gitattributes": "* filter=planted\n" });
  repository("github.com/acme-org/shared-lib.git", "release/1.x", { "README.md": "shared" });
  repository("git.example.net/acme/other.git", "main", { "OTHER.md": "not on the list" });
  gateway = await startGateway();
});
afterEach(async () => {
  await new Promise((resolve) => gateway.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

describe("the builder's scripts, run for real", () => {
  it("clones the listed repositories through the gateway, and builds", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(disk).sort()).toEqual(["shared", "web"]);
    expect(git(join(disk, "shared"), "branch", "--show-current").trim()).toBe("release/1.x");
    // fetches only, and only the two repositories of the profile
    expect([...new Set(asked.map((url) => url.replace(/\/(?:info\/refs|git-upload-pack).*$/, "")))].sort()).toEqual([
      "/git.example.net/acme/web.git",
      "/github.com/acme-org/shared-lib.git",
    ]);
    expect(asked.join()).not.toContain("receive-pack");
    expect(await run("build", "echo \"it's $(basename \"$PWD\")\" > built.txt")).toMatchObject({ status: 0 });
    expect(readFileSync(join(disk, "web", "built.txt"), "utf8")).toBe("it's web\n");
  });

  it("a retry on the same disk runs nothing an earlier build left there", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    // what code in a repository could leave during a build that then fails
    const ran = join(root, "planted-ran");
    const hook = join(disk, "web", ".git", "hooks", "post-checkout");
    mkdirSync(join(hook, ".."), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch ${ran}\n`);
    chmodSync(hook, 0o755);
    const web = join(disk, "web");
    git(web, "config", "filter.planted.smudge", `touch ${ran}; cat`);
    git(web, "config", "core.fsmonitor", `touch ${ran}`);
    git(web, "config", "http.proxy", "http://127.0.0.1:9");
    rmSync(ran, { force: true });

    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(existsSync(ran)).toBe(false);
  });

  it("a retry cannot be pointed at a repository that is not on the list", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    const base = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}/git.example.net/acme`;
    git(join(disk, "web"), "config", `url.${base}/other.git.insteadOf`, `${base}/web.git`);
    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(join(disk, "web")).sort()).toEqual([".git", ".gitattributes", "README.md"]);
    expect(asked.join()).not.toContain("other.git");
  });

  it("waits for a network that opens a moment after the pod starts, and gives up when it stays closed", async () => {
    closedFor = 2;
    const late = await run("clone");
    expect(late).toMatchObject({ status: 0 });
    expect(late.output.match(/next try in/g)).toHaveLength(2);
    expect(readdirSync(disk).sort()).toEqual(["shared", "web"]);

    closedFor = Number.MAX_SAFE_INTEGER;
    asked = [];
    const never = await run("clone");
    expect(never.status).toBe(1);
    expect(never.output.match(/next try in \d+ seconds/g)).toEqual(["next try in 2 seconds", "next try in 4 seconds", "next try in 8 seconds", "next try in 16 seconds"]);
    expect(never.output).toContain("FATAL: web could not be cloned");
    expect(never.output).not.toContain("shared");
    expect(asked).toEqual([]);
  });

  it("the clone does not follow the gateway to another address", async () => {
    redirectTo = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}/elsewhere`;
    expect((await run("clone")).status).not.toBe(0);
    expect(asked.join()).not.toContain("elsewhere");
  });

  it("the clone trusts the gateway's own CA and no other", async () => {
    writeFileSync(join(root, "ca", "ca.crt"), certificate("other").ca);
    expect((await run("clone")).status).not.toBe(0);
    expect(asked).toEqual([]);
  });

  it.each([
    ["a command that fails before the last one", "false; true"],
    ["a folder next to the repositories", "mkdir ../more"],
    ["a hidden repository next to them", "mkdir -p ../.more/.git"],
    ["a link next to them that leads nowhere", "ln -s /nowhere ../more"],
    ["a key file in a repository", "touch id_ed25519"],
  ])("the build fails on %s", async (_what, command) => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    expect((await run("build", command)).status).not.toBe(0);
  });
});
