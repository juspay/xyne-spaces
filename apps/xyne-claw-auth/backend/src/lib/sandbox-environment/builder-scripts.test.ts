import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer, type Server } from "node:https";
import { connect, type AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseGitGatewayRequest } from "xyne-claw-shared/git-scope";
import { generateEnvironmentFiles, generatedObjects } from "./generate.js";
import { parseEnvironmentSettings, resolveRepos } from "./settings.js";
import { TEST_CLUSTER, TEST_LISTS, testSettings } from "./test-fixtures.js";

/**
 * Runs the two scripts of a generated builder for real, with bash, git and ssh, on a folder that stands in for the
 * disk. The git hosts are two ssh servers on this machine, each with its own host key and its own accepted key; the
 * proxy is a small one that takes CONNECT, to port 443 of those two names, as the cluster's does. Every key is made when
 * a test runs: TEST ONLY. Needs git, openssl and sshd (openssh-server).
 *
 * What these cannot show is that the build step has no way to the key's folder: here both steps run on one machine. The
 * generated Job gives the key's volume to the clone step alone (generate.test.ts, checklist.test.ts C1).
 *
 * The last block does the same for a sandbox's git: the variables its template sets, and the addresses a profile has.
 * The gateway is a small HTTPS server with a certificate from a CA made for the test, that hands each request to git's
 * own http backend.
 */
let root = "";
let disk = "";
let gateway: Server;
/** What the stand-in gateway was asked for, path and query. */
let asked: string[] = [];
let proxy: HttpServer;
/** What the stand-in proxy was asked to connect to, "host:port". */
let connected: string[] = [];
/** How many of the next connections the proxy closes at once, as a pod's network does in its first moment. */
let closedFor = 0;
/** The git hosts' ssh names, as TEST_CLUSTER has them, with the port of the server that stands in for each. */
let hosts: Record<string, { port: number; server: ChildProcess }> = {};
const BITBUCKET = "ssh.git.example.net";
const GITHUB = "ssh.github.com";
const SSHD = ["/usr/sbin/sshd", "/usr/bin/sshd", "/usr/local/sbin/sshd"].find((path) => existsSync(path));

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
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** A key pair, TEST ONLY: made now, gone with the test's folder. */
function keyPair(name: string): { path: string; publicKey: string; fingerprint: string } {
  const path = join(root, "made", name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "TEST ONLY", "-f", path], { stdio: "ignore" });
  const publicKey = readFileSync(`${path}.pub`, "utf8").split(" ").slice(0, 2).join(" ");
  return { path, publicKey, fingerprint: execFileSync("ssh-keygen", ["-l", "-f", `${path}.pub`], { encoding: "utf8" }).split(" ")[1]! };
}

/** An ssh server that stands in for one git host: one accepted key, and git's own server side for that host's repositories. */
async function startGitHost(sshHost: string, folder: string): Promise<void> {
  if (!SSHD) throw new Error("these tests need sshd (openssh-server)");
  const at = (name: string): string => join(root, "made", `${sshHost}-${name}`);
  const host = keyPair(`${sshHost}-host`);
  const key = keyPair(`${sshHost}-key`);
  writeFileSync(at("accepted"), `${key.publicKey}\n`);
  // what the server runs for any command it is asked: git-upload-pack on one of its own repositories, and a line in its log
  writeFileSync(
    at("serve"),
    `#!/bin/bash
printf '%s\\n' "$SSH_ORIGINAL_COMMAND" >> '${at("ran")}'
asked="^git-upload-pack '/([a-z0-9._/-]+)'$"
[[ "$SSH_ORIGINAL_COMMAND" =~ $asked ]] || exit 1
export HOME='${root}' GIT_CONFIG_NOSYSTEM=1
exec git upload-pack '${join(root, "remote", folder)}'/"\${BASH_REMATCH[1]}"
`,
  );
  chmodSync(at("serve"), 0o755);
  writeFileSync(at("ran"), "");
  const port = await new Promise<number>((resolve) => {
    const probe = createHttpServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  writeFileSync(
    at("config"),
    [`Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${host.path}`, `AuthorizedKeysFile ${at("accepted")}`, "StrictModes no", "PasswordAuthentication no", "KbdInteractiveAuthentication no", "UsePAM no", "PidFile none", "LogLevel VERBOSE", `ForceCommand ${at("serve")}`, ""].join("\n"),
  );
  const server = spawn(SSHD, ["-D", "-f", at("config"), "-E", at("log")], { stdio: "ignore" });
  hosts[sshHost] = { port, server };
  for (let tries = 0; !readIf(at("log")).includes("listening on"); tries += 1) {
    if (tries > 100) throw new Error(`the test's ssh server did not start: ${readIf(at("log"))}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  mkdirSync(join(root, "git-keys", sshHost), { recursive: true });
  writeFileSync(join(root, "git-keys", sshHost, "private_key"), readFileSync(key.path), { mode: 0o400 });
}

const readIf = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");
/** The commands a git host was asked to run, and its log. */
const ranOn = (sshHost: string): string[] => readIf(join(root, "made", `${sshHost}-ran`)).split("\n").filter(Boolean);
const logOf = (sshHost: string): string => readIf(join(root, "made", `${sshHost}-log`));
const publicKeyOf = (name: string): string => readFileSync(join(root, "made", `${name}.pub`), "utf8").split(" ").slice(0, 2).join(" ");
const fingerprintOf = (name: string): string => execFileSync("ssh-keygen", ["-l", "-f", join(root, "made", `${name}.pub`)], { encoding: "utf8" }).split(" ")[1]!;

/** CONNECT to port 443 of the two git hosts, and nothing else: what the builder's line in the proxy's config allows. */
function startProxy(): Promise<HttpServer> {
  const server = createHttpServer((_request, response) => void response.writeHead(403).end());
  server.on("connection", (socket) => {
    if (closedFor > 0) {
      closedFor -= 1;
      socket.destroy();
    }
  });
  server.on("connect", (request, socket, head) => {
    connected.push(request.url ?? "");
    socket.on("error", () => undefined);
    const host = Object.entries(hosts).find(([name]) => request.url === `${name}:443`)?.[1];
    if (!host) return void socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const upstream = connect(host.port, "127.0.0.1", () => {
      // squid says HTTP/1.1; macOS's nc knows 1.0 only, and the image's (netcat-openbsd) knows both
      socket.write("HTTP/1.0 200 Connection established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** The platform with the host keys of this test's servers. They run as this user, so ssh signs in as this user. */
const cluster = () => ({
  ...TEST_CLUSTER,
  builderGitHosts: Object.fromEntries(
    Object.entries(TEST_CLUSTER.builderGitHosts).map(([name, host]) => [
      name,
      { ...host, sshUser: userInfo().username, knownHosts: [`[${host.sshHost}]:443 ${publicKeyOf(`${host.sshHost}-host`)}`] },
    ]),
  ),
});

type Run = { status: number | null; output: string };

function bash(script: string, env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn("bash", ["-c", script], { env: { ...env, PATH: process.env["PATH"] }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("close", (status) => resolve({ status, output }));
  });
}

function run(step: "clone" | "build", extraBuildCommands?: string, platform: typeof TEST_CLUSTER = cluster()): Promise<Run> {
  const settings = testSettings(extraBuildCommands === undefined ? {} : { extraBuildCommands });
  const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster: platform, requestId: "req-1" });
  const job = generatedObjects(set).find((entry) => entry.object["kind"] === "Job")!.object as Record<string, any>;
  const pod = job["spec"].template.spec;
  const container = step === "clone" ? pod.initContainers[0] : pod.containers[0];
  const env: Record<string, string> = {};
  for (const variable of container.env as Array<{ name: string; value: string }>) {
    if (/_proxy$/i.test(variable.name) && variable.name !== "BUILD_GIT_PROXY") continue;
    env[variable.name] = variable.value
      // what Kubernetes does with a value: "$$" is one "$"
      .replace(/\$\$/g, "$")
      .replaceAll("192.0.2.12:3134", `127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  }
  const script = (container.command[2] as string)
    .replaceAll("/home/nixuser/workspace", disk)
    .replaceAll("/home/nixuser", join(root, "home"))
    .replaceAll("/tmp/clone-home", join(root, "clone-home"))
    .replaceAll("/tmp/git-keys", join(root, "git-keys"))
    // the pause between two tries
    .replace('sleep "$wait"', ":");
  return bash(script, env);
}

/** Every file under a folder, links not followed, as text. */
function allText(folder: string): string {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
    .join("\n");
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "builder-scripts-"));
  disk = join(root, "disk");
  asked = [];
  connected = [];
  hosts = {};
  closedFor = 0;
  for (const dir of ["disk", "home", "clone-home", "made"]) mkdirSync(join(root, dir), { recursive: true });
  repository("git.example.net/acme/web.git", "main", { "README.md": "web", ".gitattributes": "* filter=planted\n" });
  repository("github.com/acme-org/shared-lib.git", "release/1.x", { "README.md": "shared" });
  repository("git.example.net/acme/other.git", "main", { "OTHER.md": "not on the list" });
  gateway = await startGateway();
  proxy = await startProxy();
  await Promise.all([startGitHost(BITBUCKET, "git.example.net"), startGitHost(GITHUB, "github.com")]);
}, 30_000);
afterEach(async () => {
  for (const { server } of Object.values(hosts)) server.kill();
  for (const server of [gateway, proxy]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  rmSync(root, { recursive: true, force: true });
});

describe("the builder's scripts, run for real", { timeout: 30_000 }, () => {
  it("clones the listed repositories over ssh, each with its own host's key, and builds", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(disk).sort()).toEqual(["shared", "web"]);
    expect(git(join(disk, "shared"), "branch", "--show-current").trim()).toBe("release/1.x");
    // through the proxy, to port 443; fetches only, and only the two repositories of the profile
    expect([...new Set(connected)].sort()).toEqual([`${BITBUCKET}:443`, `${GITHUB}:443`]);
    expect(ranOn(BITBUCKET)).toEqual(["git-upload-pack '/acme/web.git'"]);
    expect(ranOn(GITHUB)).toEqual(["git-upload-pack '/acme-org/shared-lib.git'"]);
    // neither host is ever shown the other one's key
    expect(logOf(BITBUCKET)).toContain(fingerprintOf(`${BITBUCKET}-key`));
    expect(logOf(BITBUCKET)).not.toContain(fingerprintOf(`${GITHUB}-key`));
    expect(logOf(GITHUB)).toContain(fingerprintOf(`${GITHUB}-key`));
    expect(logOf(GITHUB)).not.toContain(fingerprintOf(`${BITBUCKET}-key`));
    // the build needs no git host
    connected = [];
    expect(await run("build", "echo \"it's $(basename \"$PWD\")\" > built.txt")).toMatchObject({ status: 0 });
    expect(readFileSync(join(disk, "web", "built.txt"), "utf8")).toBe("it's web\n");
    expect(connected).toEqual([]);
  });

  it.each([
    ["a clone that worked", true],
    ["a clone that failed", false],
  ])("leaves no key on the disk, in the memory folder or in the log after %s", async (_what, works) => {
    if (!works) rmSync(join(root, "remote", "github.com"), { recursive: true });
    const result = await run("clone");
    expect(result.status).toBe(works ? 0 : 1);
    expect(existsSync(join(disk, "web", ".git"))).toBe(true);
    for (const host of [BITBUCKET, GITHUB]) {
      // the key's own lines, without the two that every key has
      const lines = readFileSync(join(root, "git-keys", host, "private_key"), "utf8").split("\n").filter((line) => line && !line.startsWith("-----"));
      expect(lines.length).toBeGreaterThan(2);
      const left = [allText(disk), allText(join(root, "clone-home")), allText(join(root, "home")), result.output].join("\n");
      for (const line of lines) expect(left.includes(line)).toBe(false);
      expect(left).not.toContain("PRIVATE KEY");
    }
    expect(existsSync(join(root, "clone-home", ".ssh"))).toBe(false);
    expect(git(join(disk, "web"), "config", "--local", "--list")).not.toMatch(/ssh(?:command|_)|git-keys|clone-home/i);
  });

  it("refuses a git host that shows another host key than the platform's, before anything is asked of it", async () => {
    const platform = cluster();
    const github = platform.builderGitHosts["github.com"]!;
    const wrong = { ...platform, builderGitHosts: { ...platform.builderGitHosts, "github.com": { ...github, knownHosts: [`[${GITHUB}]:443 ${keyPair("another").publicKey}`] } } };
    const result = await run("clone", undefined, wrong);
    expect(result.status).toBe(1);
    expect(result.output).toContain("Host key verification failed");
    expect(result.output).toContain("FATAL: shared could not be cloned");
    expect(ranOn(GITHUB)).toEqual([]);
    expect(logOf(GITHUB)).not.toContain(fingerprintOf(`${GITHUB}-key`));
  });

  it("a retry on the same disk runs nothing an earlier build left there", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    // what code in a repository could leave during a build that then fails
    const ran = join(root, "planted-ran");
    const web = join(disk, "web");
    const program = join(disk, "web", "planted.sh");
    writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> ${ran}\n[ "$1" != smudge ] || cat\n`);
    chmodSync(program, 0o755);
    mkdirSync(join(web, ".git", "hooks"));
    for (const hook of ["post-checkout", "reference-transaction", "pre-auto-gc"]) {
      writeFileSync(join(web, ".git", "hooks", hook), `#!/bin/sh\necho ${hook} >> ${ran}\n`);
      chmodSync(join(web, ".git", "hooks", hook), 0o755);
    }
    const plant = (folder: string): void => {
      for (const [name, value] of [["core.sshCommand", program], ["core.fsmonitor", program], ["filter.planted.smudge", `${program} smudge`], ["core.askPass", program], ["credential.helper", program], ["uploadpack.packObjectsHook", program]]) git(folder, "config", name!, value!);
    };
    plant(web);
    // the whole disk as a repository of its own, with settings git would find from any folder below it
    git(disk, "init", "-q", ".");
    plant(disk);
    writeFileSync(join(disk, ".gitconfig"), `[core]\n\tsshCommand = ${program}\n\thooksPath = ${join(web, ".git", "hooks")}\n[init]\n\ttemplateDir = ${join(web, ".git")}\n`);

    // these settings do run when git is used inside that folder: the test would see it
    await bash(`cd '${web}' && git fetch origin`, { HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1" });
    expect(readIf(ran)).toContain("planted.sh");
    rmSync(ran);

    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readIf(ran)).toBe("");
    expect(git(web, "config", "--local", "--list")).not.toContain("planted");
    expect(readdirSync(web).sort()).toEqual([".git", ".gitattributes", "README.md"]);
    // and the build refuses the disk: a repository is on it that is not on the profile's list
    expect((await run("build")).output).toContain(".git is a hidden repository on this disk");
  });

  it("a retry follows no link an earlier build put where a repository goes", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    const elsewhere = join(root, "home", "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "kept.txt"), "kept");
    rmSync(join(disk, "web"), { recursive: true });
    symlinkSync(elsewhere, join(disk, "web"));
    // one to a file, and one that leads nowhere
    rmSync(join(disk, "shared"), { recursive: true });
    symlinkSync(join(root, "home", "nowhere"), join(disk, "shared"));

    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(elsewhere)).toEqual(["kept.txt"]);
    expect(existsSync(join(root, "home", "nowhere"))).toBe(false);
    expect(readdirSync(disk, { withFileTypes: true }).map((entry) => [entry.name, entry.isDirectory()]).sort()).toEqual([["shared", true], ["web", true]]);
  });

  it("a retry cannot be pointed at a repository that is not on the list", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    const base = `ssh://${userInfo().username}@${BITBUCKET}:443/acme`;
    git(join(disk, "web"), "config", `url.${base}/other.git.insteadOf`, `${base}/web.git`);
    writeFileSync(join(disk, ".gitconfig"), `[url "${base}/other.git"]\n\tinsteadOf = ${base}/web.git\n`);
    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(join(disk, "web")).sort()).toEqual([".git", ".gitattributes", "README.md"]);
    expect(ranOn(BITBUCKET).join()).not.toContain("other.git");
  });

  it("waits for a network that opens a moment after the pod starts, and gives up when it stays closed", async () => {
    closedFor = 2;
    const late = await run("clone");
    expect(late).toMatchObject({ status: 0 });
    expect(late.output.match(/next try in/g)).toHaveLength(2);
    expect(readdirSync(disk).sort()).toEqual(["shared", "web"]);

    closedFor = Number.MAX_SAFE_INTEGER;
    connected = [];
    const never = await run("clone");
    expect(never.status).toBe(1);
    expect(never.output.match(/next try in \d+ seconds/g)).toEqual(["next try in 2 seconds", "next try in 4 seconds", "next try in 8 seconds", "next try in 16 seconds"]);
    expect(never.output).toContain("FATAL: web could not be cloned");
    expect(never.output).not.toContain("shared");
    expect(connected).toEqual([]);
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

  /** Programs that only write down how they were called. The image's profile script puts them first on the PATH, as Nix does. */
  function programs(...names: string[]): () => string {
    const called = join(root, "called");
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const name of names) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> ${called}\n`);
      chmodSync(join(bin, name), 0o755);
    }
    const profile = join(root, "home", ".nix-profile", "etc", "profile.d");
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, "nix.sh"), `PATH=${bin}:$PATH\n`);
    return () => readIf(called);
  }

  it("downloads no Ruby, Rust or Python package, says so for each lock file, and goes on building", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    const called = programs("bundle", "cargo", "pip", "pip3", "poetry", "uv", "pipenv", "npm");
    const locks = ["Gemfile.lock", "Cargo.lock", "requirements.txt", "poetry.lock", "uv.lock", "Pipfile.lock"];
    for (const lock of [...locks, "package-lock.json"]) writeFileSync(join(disk, "web", lock), "");
    const built = await run("build", "echo done > built.txt");
    expect(built).toMatchObject({ status: 0 });
    for (const lock of locks) expect(built.output).toContain(`SKIP web: ${lock} found; a builder cannot reach the sites of its packages, so they are not on this disk`);
    // the npm packages next to them are installed, and what the request adds still runs
    expect(called()).toBe("npm ci --no-audit --no-fund\n");
    expect(readFileSync(join(disk, "web", "built.txt"), "utf8")).toBe("done\n");
  });

  it.each([
    ["yarn 1, from yarn's own registry", 'left-pad@^1.3.0:\n  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#5b8a3a7765dfe001261dde915589e782f8c94d1e"\n', false],
    ["yarn 2 and later", "__metadata:\n  version: 8\n", false],
    ["yarn 1, from npm's registry", 'left-pad@^1.3.0:\n  resolved "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz#5b8a3a7765dfe001261dde915589e782f8c94d1e"\n', true],
  ])("a yarn.lock of %s", async (_what, lock, installs) => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    const called = programs("yarn");
    writeFileSync(join(disk, "web", "yarn.lock"), lock);
    const built = await run("build");
    expect(built).toMatchObject({ status: 0 });
    expect([called(), built.output.includes("SKIP web: the packages of yarn.lock come from registry.yarnpkg.com")]).toEqual(installs ? ["yarn install --frozen-lockfile\n", false] : ["", true]);
  });

  it("an install that fails still fails the build", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    programs("npm");
    writeFileSync(join(root, "bin", "npm"), "#!/bin/sh\nexit 7\n");
    writeFileSync(join(disk, "web", "package-lock.json"), "{}");
    expect((await run("build")).status).not.toBe(0);
  });
});

describe("git in a sandbox, with the settings its template sets", { timeout: 30_000 }, () => {
  /** git as a sandbox runs it. Nothing can leave this machine: no ssh, and a dead proxy for the rest. */
  async function sandboxGit(cwd: string, ...args: string[]): Promise<Run> {
    const settings = testSettings();
    const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, requestId: "req-1" });
    const template = generatedObjects(set).find((entry) => entry.object["kind"] === "SandboxTemplate")!.object as Record<string, any>;
    const variables = template["spec"].podTemplate.spec.containers[0].env as Array<{ name: string; value: string }>;
    const env = Object.fromEntries(
      variables
        .filter((variable) => variable.name.startsWith("GIT_"))
        .map(({ name, value }) => [
          name,
          value.replaceAll(`https://${TEST_CLUSTER.services.gitGateway.address}/`, `https://127.0.0.1:${(gateway.address() as AddressInfo).port}/`).replaceAll("/etc/git-gateway-ca", join(root, "ca")),
        ]),
    );
    return new Promise((resolve) => {
      const child = spawn("git", args, {
        cwd,
        env: { ...env, PATH: process.env["PATH"], HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "false", https_proxy: "http://127.0.0.1:9", no_proxy: "127.0.0.1" },
      });
      let output = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.on("close", (status) => resolve({ status, output }));
    });
  }
  const lsRemote = (url: string): Promise<Run> => sandboxGit(root, "ls-remote", "--heads", url);

  it("fetches a disk's repositories through the gateway, from the address the builder left on it", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    for (const [folder, origin, repo] of [["web", "ssh://git@ssh.git.example.net/acme/web.git", "git.example.net/acme/web"], ["shared", "https://github.com/acme-org/shared-lib.git", "github.com/acme-org/shared-lib"]] as const) {
      expect(git(join(disk, folder), "config", "remote.origin.url").trim()).toBe(origin);
      asked = [];
      expect(await sandboxGit(join(disk, folder), "fetch", "origin")).toMatchObject({ status: 0 });
      expect([...new Set(asked.map((url) => url.replace(/\/(?:info\/refs|git-upload-pack).*$/, "")))]).toEqual([`/${repo}.git`]);
    }
  });

  it.each([
    ["a Bitbucket server over ssh, as the profiles have it", "ssh://git@ssh.git.example.net/acme/web.git", "git.example.net/acme/web"],
    ["a Bitbucket server over HTTPS", "https://git.example.net/scm/acme/web.git", "git.example.net/acme/web"],
    ["GitHub, the short ssh form", "git@github.com:acme-org/shared-lib.git", "github.com/acme-org/shared-lib"],
    ["GitHub over ssh", "ssh://git@github.com/acme-org/shared-lib.git", "github.com/acme-org/shared-lib"],
    ["GitHub over HTTPS", "https://github.com/acme-org/shared-lib.git", "github.com/acme-org/shared-lib"],
  ])("%s goes to the gateway, as the repository on the signed list", async (_what, url, repo) => {
    const answer = await lsRemote(url);
    expect(answer).toMatchObject({ status: 0, output: expect.stringMatching(/^[0-9a-f]{40}\trefs\/heads\//) });
    // the gateway's own path, host and project first, nothing of the address's form left in it
    expect(asked).toEqual([`/${repo}.git/info/refs?service=git-upload-pack`, `/${repo}.git/git-upload-pack`]);
    expect(parseGitGatewayRequest("GET", asked[0])).toMatchObject({ ok: true, request: { repo, op: "fetch" } });
    expect(resolveRepos({ repos: [{ url, branch: "main" }] })[0]!.scopeRepo).toBe(repo);
    const parsed = parseEnvironmentSettings(testSettings({ repos: [{ url, branch: "main", access: "r" }] }), TEST_LISTS, TEST_CLUSTER);
    expect(parsed.ok).toBe(true);
  });

  it.each([
    ["a port", "ssh://git@ssh.git.example.net:7999/acme/web.git"],
    ["the HTTPS name over ssh", "ssh://git@git.example.net/acme/web.git"],
    ["the short ssh form", "git@ssh.git.example.net:acme/web.git"],
    ["HTTPS without /scm/", "https://git.example.net/acme/web.git"],
    ["no scheme", "git.example.net/acme/web"],
    ["no scheme, on GitHub", "github.com/acme-org/shared-lib"],
    ["another case, which git would not match", "https://GitHub.com/acme-org/shared-lib.git"],
  ])("refuses in a request an address with %s: a sandbox's git would not reach the gateway with it", async (_what, url) => {
    expect((await lsRemote(url)).status).not.toBe(0);
    expect(asked).toEqual([]);
    const parsed = parseEnvironmentSettings(testSettings({ repos: [{ url, branch: "main", access: "r" }] }), TEST_LISTS, TEST_CLUSTER);
    expect(parsed).toEqual({ ok: false, problems: [expect.stringMatching(/^repos\.0\.url: write this repository's clone address as .+ or /)] });
    expect(parsed.ok ? "" : parsed.problems[0]).not.toContain(url);
  });

  it.each(["ssh://git@ssh.git.example.net/~someone/web.git", "https://git.example.net/scm/~someone/web.git"])("refuses a personal space in either form: %s", (url) => {
    const parsed = parseEnvironmentSettings(testSettings({ repos: [{ url, branch: "main", access: "r" }] }), TEST_LISTS, TEST_CLUSTER);
    expect(parsed).toEqual({ ok: false, problems: [expect.stringContaining("a personal space has no Bitbucket project")] });
  });
});
