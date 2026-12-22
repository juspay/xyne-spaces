import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseGitGatewayRequest } from "xyne-claw-shared/git-scope";
import { generateEnvironmentFiles, generatedObjects } from "./generate.js";
import { parseEnvironmentSettings, resolveRepos, type EnvironmentSettings, type RepoVisibility } from "./settings.js";
import { TEST_CLUSTER, TEST_LISTS, TEST_VISIBILITY, testSettings } from "./test-fixtures.js";

/**
 * Runs the two scripts of a generated builder for real, with bash and git, on a folder that stands in for the disk.
 * GitHub is a small HTTPS server on this machine, with a certificate for github.com from a CA made for the test, that
 * hands each request to git's own http backend and writes down what it was asked and with which headers. The proxy is
 * a small one that takes CONNECT to github.com:443 and nothing else, as the builders' port of the cluster's does. No
 * key, no token and no login anywhere: the builder has none to give. Needs git and openssl.
 *
 * The last block does the same for a sandbox's git: the variables its template sets, and the addresses a profile has.
 * The gateway is a small HTTPS server with a certificate from another CA made for the test, that serves every host's
 * repositories under the gateway's own paths.
 */
let root = "";
let disk = "";
let gateway: Server;
/** What the stand-in gateway was asked for, path and query. */
let asked: string[] = [];
let github: Server;
/** What the stand-in GitHub was asked for, and whether a login came with it. */
let githubAsked: Array<{ url: string; login: boolean }> = [];
/** Paths the stand-in GitHub answers otherwise than git would: a status and its headers. */
let githubAnswers: Record<string, { status: number; headers: Record<string, string> }> = {};
let proxy: HttpServer;
/** What the stand-in proxy was asked to connect to, "host:port". */
let connected: string[] = [];
/** How many of the next connections the proxy closes at once, as a pod's network does in its first moment. */
let closedFor = 0;
/** The test CA the stand-in GitHub's certificate is from: git trusts it here as it trusts GitHub's own CA in the image. */
let githubCa = "";

/**
 * A request's settings whose main repository and one more are public on GitHub, and one is on a Bitbucket server: two
 * on the disk, one off it.
 */
const PUBLIC: Partial<EnvironmentSettings> = {
  repos: [
    { url: "https://github.com/acme-org/shared-lib.git", branch: "release/1.x", folder: "shared", access: "r" },
    { url: "git@github.com:acme-org/tools.git", branch: "main", access: "r" },
    { url: "ssh://git@ssh.git.example.net/acme/web.git", branch: "main", access: "rw" },
  ],
};
const PUBLIC_VISIBILITY: RepoVisibility = new Map([
  ["github.com/acme-org/shared-lib", "public"],
  ["github.com/acme-org/tools", "public"],
]);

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

/** A CA and a certificate it signed for one name (`san`, as openssl writes it), TEST ONLY: made now, gone with the test's folder. */
function certificate(name: string, san: string): { ca: string; key: string; cert: string } {
  const at = (file: string): string => join(root, `${name}-${file}`);
  const openssl = (...args: string[]): void => void execFileSync("openssl", args, { cwd: root, stdio: "ignore" });
  writeFileSync(at("ext"), `basicConstraints=critical,CA:FALSE\nsubjectAltName=${san}\n`);
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}-ca`, "-keyout", at("ca.key"), "-out", at("ca.crt"));
  openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${name}`, "-keyout", at("tls.key"), "-out", at("tls.csr"));
  openssl("x509", "-req", "-days", "2", "-in", at("tls.csr"), "-CA", at("ca.crt"), "-CAkey", at("ca.key"), "-CAcreateserial", "-extfile", at("ext"), "-out", at("tls.crt"));
  return { ca: readFileSync(at("ca.crt"), "utf8"), key: readFileSync(at("tls.key"), "utf8"), cert: readFileSync(at("tls.crt"), "utf8") };
}

/** git's own server side for the repositories under `projectRoot`, one process per request (the CGI way: headers, a blank line, the body). */
function gitBackend(projectRoot: string, request: IncomingMessage, response: ServerResponse): void {
  const [path = "", query = ""] = (request.url ?? "").split("?");
  const backend = spawn("git", ["http-backend"], {
    env: {
      PATH: process.env["PATH"],
      GIT_PROJECT_ROOT: projectRoot,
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
}

/** The git gateway, at its own address, with its own CA: every host's repositories, under host/path. */
function startGateway(): Promise<Server> {
  const { ca, key, cert } = certificate("git-gateway", "IP:127.0.0.1");
  mkdirSync(join(root, "ca"), { recursive: true });
  writeFileSync(join(root, "ca", "ca.crt"), ca);
  const server = createServer({ key, cert }, (request, response) => {
    asked.push(request.url ?? "");
    gitBackend(join(root, "remote"), request, response);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** GitHub, as anybody sees it with no login: its public repositories, over HTTPS, with a certificate for github.com. */
function startGitHub(): Promise<Server> {
  const { ca, key, cert } = certificate("github", "DNS:github.com");
  githubCa = join(root, "github-ca.pem");
  writeFileSync(githubCa, ca);
  const server = createServer({ key, cert }, (request, response) => {
    const url = request.url ?? "";
    githubAsked.push({ url, login: request.headers.authorization !== undefined });
    const answer = Object.entries(githubAnswers).find(([path]) => url.startsWith(path))?.[1];
    if (answer) return void response.writeHead(answer.status, answer.headers).end();
    gitBackend(join(root, "remote", "github.com"), request, response);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const readIf = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");
/** The repositories the stand-in GitHub was asked for. */
const githubRepos = (): string[] => [...new Set(githubAsked.map(({ url }) => url.replace(/\/(?:info\/refs|git-upload-pack).*$/, "")))];

/** CONNECT to github.com:443, and nothing else: what the builders' port of the cluster's proxy lets a clone reach. */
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
    if (request.url !== "github.com:443") return void socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const upstream = connect((github.address() as AddressInfo).port, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

type Run = { status: number | null; output: string };

function bash(script: string, env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn("bash", ["-c", script], { env: { ...env, PATH: process.env["PATH"] }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("close", (status) => resolve({ status, output }));
  });
}

/**
 * Runs one step of the builder generated for these settings. `trustGitHub`: git trusts the stand-in GitHub's CA, as the
 * image's git trusts GitHub's own; nothing of it is in the generated files.
 */
function run(step: "clone" | "build", overrides: Partial<EnvironmentSettings> = PUBLIC, { visibility = PUBLIC_VISIBILITY, trustGitHub = true } = {}): Promise<Run> {
  const settings = testSettings(overrides);
  const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, visibility, requestId: "req-1" });
  const job = generatedObjects(set).find((entry) => entry.object["kind"] === "Job")!.object as Record<string, any>;
  const pod = job["spec"].template.spec;
  const container = step === "clone" ? pod.initContainers[0] : pod.containers[0];
  const env: Record<string, string> = trustGitHub && step === "clone" ? { GIT_SSL_CAINFO: githubCa } : {};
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
    // the pause between two tries
    .replace('sleep "$wait"', ":");
  return bash(script, env);
}
const build = (extraBuildCommands?: string): Promise<Run> => run("build", { ...PUBLIC, ...(extraBuildCommands === undefined ? {} : { extraBuildCommands }) });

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
  githubAsked = [];
  githubAnswers = {};
  connected = [];
  closedFor = 0;
  for (const dir of ["disk", "home", "clone-home"]) mkdirSync(join(root, dir), { recursive: true });
  repository("git.example.net/acme/web.git", "main", { "README.md": "web" });
  repository("github.com/acme-org/shared-lib.git", "release/1.x", { "README.md": "shared", ".gitattributes": "* filter=planted\n" });
  repository("github.com/acme-org/tools.git", "main", { "README.md": "tools" });
  repository("github.com/acme-org/other.git", "main", { "OTHER.md": "not on the list" });
  gateway = await startGateway();
  github = await startGitHub();
  proxy = await startProxy();
}, 30_000);
afterEach(async () => {
  for (const server of [gateway, github, proxy]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  rmSync(root, { recursive: true, force: true });
});

describe("the builder's scripts, run for real", { timeout: 30_000 }, () => {
  it("clones the public GitHub repositories over HTTPS with no login, leaves the others to the sandboxes, and builds", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(disk).sort()).toEqual(["shared", "tools"]);
    expect(git(join(disk, "shared"), "branch", "--show-current").trim()).toBe("release/1.x");
    // the address each repository was typed with is the one a sandbox fetches from, through the gateway
    expect(git(join(disk, "tools"), "config", "remote.origin.url").trim()).toBe("git@github.com:acme-org/tools.git");
    // through the proxy to github.com:443 only, the two public repositories only, and never a login
    expect([...new Set(connected)]).toEqual(["github.com:443"]);
    expect(githubRepos().sort()).toEqual(["/acme-org/shared-lib.git", "/acme-org/tools.git"]);
    expect(githubAsked.filter(({ login }) => login)).toEqual([]);
    expect(asked).toEqual([]);
    // the build needs no git host
    connected = [];
    expect(await build("echo \"it's $(basename \"$PWD\")\" > built.txt")).toMatchObject({ status: 0 });
    expect(readFileSync(join(disk, "shared", "built.txt"), "utf8")).toBe("it's shared\n");
    expect(connected).toEqual([]);
  });

  it("clones nothing when no repository is public, and the build keeps an empty disk", async () => {
    const result = await run("clone", PUBLIC, { visibility: new Map([["github.com/acme-org/shared-lib", "private"], ["github.com/acme-org/tools", "private"]]) });
    expect(result).toMatchObject({ status: 0 });
    expect(result.output).toContain("== clone finished ==");
    expect([readdirSync(disk), connected]).toEqual([[], []]);
    expect(await run("build", testSettings(), { visibility: new Map([["github.com/acme-org/shared-lib", "private"]]) })).toMatchObject({ status: 0 });
    expect(readdirSync(disk)).toEqual([]);
  });

  it("leaves no login on the disk, in the memory folder or in the log: there is none to leave", async () => {
    const result = await run("clone");
    expect(result.status).toBe(0);
    const left = [allText(disk), allText(join(root, "clone-home")), allText(join(root, "home")), result.output].join("\n");
    expect(left).not.toMatch(/PRIVATE KEY|authorization|password|x-access-token/i);
    expect(readdirSync(join(root, "clone-home"))).toEqual([]);
    expect(git(join(disk, "shared"), "config", "--local", "--list")).not.toMatch(/ssh|credential|proxy|extraheader|clone-home/i);
  });

  it("asks for no login and sends none when GitHub wants one: a repository that went private since is not cloned", async () => {
    githubAnswers["/acme-org/tools.git/"] = { status: 401, headers: { "WWW-Authenticate": 'Basic realm="GitHub"' } };
    const result = await run("clone");
    expect(result.status).toBe(1);
    expect(result.output).toContain("FATAL: tools could not be cloned");
    expect(githubAsked.filter(({ login }) => login)).toEqual([]);
  });

  it("follows no redirect: a repository that was renamed or moved is not taken for the one on the list", async () => {
    githubAnswers["/acme-org/tools.git/"] = { status: 301, headers: { Location: "https://github.com/acme-org/other.git/info/refs?service=git-upload-pack" } };
    const result = await run("clone");
    expect(result.status).toBe(1);
    expect(result.output).toContain("FATAL: tools could not be cloned");
    expect(githubRepos()).not.toContain("/acme-org/other.git");
  });

  it("checks GitHub's certificate: a server that can't show one GitHub's CA signed is refused before anything is asked of it", async () => {
    const result = await run("clone", PUBLIC, { trustGitHub: false });
    expect(result.status).toBe(1);
    expect(result.output).toContain("FATAL: shared could not be cloned");
    expect(githubAsked).toEqual([]);
  });

  it("a retry on the same disk runs nothing an earlier build left there", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    // what code in a repository could leave during a build that then fails
    const ran = join(root, "planted-ran");
    const shared = join(disk, "shared");
    const program = join(disk, "shared", "planted.sh");
    writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> ${ran}\n[ "$1" != smudge ] || cat\n`);
    chmodSync(program, 0o755);
    mkdirSync(join(shared, ".git", "hooks"));
    for (const hook of ["post-checkout", "reference-transaction", "pre-auto-gc"]) {
      writeFileSync(join(shared, ".git", "hooks", hook), `#!/bin/sh\necho ${hook} >> ${ran}\n`);
      chmodSync(join(shared, ".git", "hooks", hook), 0o755);
    }
    const plant = (folder: string): void => {
      for (const [name, value] of [["core.sshCommand", program], ["core.fsmonitor", program], ["filter.planted.smudge", `${program} smudge`], ["core.askPass", program], ["credential.helper", program], ["uploadpack.packObjectsHook", program], ["http.proxy", "http://192.0.2.99:1"]]) git(folder, "config", name!, value!);
    };
    plant(shared);
    // the whole disk as a repository of its own, with settings git would find from any folder below it
    git(disk, "init", "-q", ".");
    plant(disk);
    writeFileSync(join(disk, ".gitconfig"), `[core]\n\tfsmonitor = ${program}\n\thooksPath = ${join(shared, ".git", "hooks")}\n[init]\n\ttemplateDir = ${join(shared, ".git")}\n`);

    // these settings do run when git is used inside that folder: the test would see it
    await bash(`cd '${shared}' && git status`, { HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1" });
    expect(readIf(ran)).toContain("planted.sh");
    rmSync(ran);

    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readIf(ran)).toBe("");
    expect(git(shared, "config", "--local", "--list")).not.toContain("planted");
    expect(readdirSync(shared).sort()).toEqual([".git", ".gitattributes", "README.md"]);
    // and the build refuses the disk: a repository is on it that is not on the profile's list
    expect((await build()).output).toContain(".git is a hidden repository on this disk");
  });

  it("a retry follows no link an earlier build put where a repository goes", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    const elsewhere = join(root, "home", "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "kept.txt"), "kept");
    rmSync(join(disk, "shared"), { recursive: true });
    symlinkSync(elsewhere, join(disk, "shared"));
    // one that leads nowhere
    rmSync(join(disk, "tools"), { recursive: true });
    symlinkSync(join(root, "home", "nowhere"), join(disk, "tools"));

    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(elsewhere)).toEqual(["kept.txt"]);
    expect(existsSync(join(root, "home", "nowhere"))).toBe(false);
    expect(readdirSync(disk, { withFileTypes: true }).map((entry) => [entry.name, entry.isDirectory()]).sort()).toEqual([["shared", true], ["tools", true]]);
  });

  it("a retry cannot be pointed at a repository that is not on the list", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    const base = "https://github.com/acme-org";
    git(join(disk, "shared"), "config", `url.${base}/other.git.insteadOf`, `${base}/shared-lib.git`);
    writeFileSync(join(disk, ".gitconfig"), `[url "${base}/other.git"]\n\tinsteadOf = ${base}/shared-lib.git\n`);
    githubAsked = [];
    expect(await run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(join(disk, "shared")).sort()).toEqual([".git", ".gitattributes", "README.md"]);
    expect(githubRepos().sort()).toEqual(["/acme-org/shared-lib.git", "/acme-org/tools.git"]);
  });

  it("waits for a network that opens a moment after the pod starts, and gives up when it stays closed", async () => {
    closedFor = 2;
    const late = await run("clone");
    expect(late).toMatchObject({ status: 0 });
    expect(late.output.match(/next try in/g)).toHaveLength(2);
    expect(readdirSync(disk).sort()).toEqual(["shared", "tools"]);

    closedFor = Number.MAX_SAFE_INTEGER;
    connected = [];
    const never = await run("clone");
    expect(never.status).toBe(1);
    expect(never.output.match(/next try in \d+ seconds/g)).toEqual(["next try in 2 seconds", "next try in 4 seconds", "next try in 8 seconds", "next try in 16 seconds"]);
    expect(never.output).toContain("FATAL: shared could not be cloned");
    expect(never.output).not.toContain("tools");
    expect(connected).toEqual([]);
  });

  it.each([
    ["a command that fails before the last one", "false; true"],
    ["a folder next to the repositories", "mkdir ../more"],
    ["a hidden repository next to them", "mkdir -p ../.more/.git"],
    ["a link next to them that leads nowhere", "ln -s /nowhere ../more"],
    ["a key file in a repository", "touch id_ed25519"],
    ["the folder of a repository that is not on the disk", "mkdir ../web"],
  ])("the build fails on %s", async (_what, command) => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    expect((await build(command)).status).not.toBe(0);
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
    for (const lock of [...locks, "package-lock.json"]) writeFileSync(join(disk, "shared", lock), "");
    const built = await build("echo done > built.txt");
    expect(built).toMatchObject({ status: 0 });
    for (const lock of locks) expect(built.output).toContain(`SKIP shared: ${lock} found; a builder cannot reach the sites of its packages, so they are not on this disk`);
    // the npm packages next to them are installed, and what the request adds still runs
    expect(called()).toBe("npm ci --no-audit --no-fund\n");
    expect(readFileSync(join(disk, "shared", "built.txt"), "utf8")).toBe("done\n");
  });

  it.each([
    ["yarn 1, from yarn's own registry", 'left-pad@^1.3.0:\n  resolved "https://registry.yarnpkg.com/left-pad/-/left-pad-1.3.0.tgz#5b8a3a7765dfe001261dde915589e782f8c94d1e"\n', false],
    ["yarn 2 and later", "__metadata:\n  version: 8\n", false],
    ["yarn 1, from npm's registry", 'left-pad@^1.3.0:\n  resolved "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz#5b8a3a7765dfe001261dde915589e782f8c94d1e"\n', true],
  ])("a yarn.lock of %s", async (_what, lock, installs) => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    const called = programs("yarn");
    writeFileSync(join(disk, "shared", "yarn.lock"), lock);
    const built = await build();
    expect(built).toMatchObject({ status: 0 });
    expect([called(), built.output.includes("SKIP shared: the packages of yarn.lock come from registry.yarnpkg.com")]).toEqual(installs ? ["yarn install --frozen-lockfile\n", false] : ["", true]);
  });

  it("an install that fails still fails the build", async () => {
    expect(await run("clone")).toMatchObject({ status: 0 });
    programs("npm");
    writeFileSync(join(root, "bin", "npm"), "#!/bin/sh\nexit 7\n");
    writeFileSync(join(disk, "shared", "package-lock.json"), "{}");
    expect((await build()).status).not.toBe(0);
  });
});

describe("git in a sandbox, with the settings its template sets", { timeout: 30_000 }, () => {
  /** git as a sandbox runs it. Nothing can leave this machine: no ssh, and a dead proxy for the rest. */
  async function sandboxGit(cwd: string, ...args: string[]): Promise<Run> {
    const settings = testSettings();
    const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, visibility: TEST_VISIBILITY, requestId: "req-1" });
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
    for (const [folder, origin, repo] of [["shared", "https://github.com/acme-org/shared-lib.git", "github.com/acme-org/shared-lib"], ["tools", "git@github.com:acme-org/tools.git", "github.com/acme-org/tools"]] as const) {
      expect(git(join(disk, folder), "config", "remote.origin.url").trim()).toBe(origin);
      asked = [];
      expect(await sandboxGit(join(disk, folder), "fetch", "origin")).toMatchObject({ status: 0 });
      expect([...new Set(asked.map((url) => url.replace(/\/(?:info\/refs|git-upload-pack).*$/, "")))]).toEqual([`/${repo}.git`]);
    }
  });

  it("clones a repository that is not on the disk through the gateway, as a sandbox does when it starts", async () => {
    const answer = await sandboxGit(root, "clone", "-q", "--depth=1", "ssh://git@ssh.git.example.net/acme/web.git", join(root, "web"));
    expect(answer).toMatchObject({ status: 0 });
    expect(readdirSync(join(root, "web")).sort()).toEqual([".git", "README.md"]);
    expect(asked[0]).toBe("/git.example.net/acme/web.git/info/refs?service=git-upload-pack");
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
