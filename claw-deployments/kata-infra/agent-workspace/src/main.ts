import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { browserServer, fromDataPlane, fromRuntime, MAX_BODY_BYTES } from "./callers.js";
import { bytesOf, DEFAULT_COMMAND_MS, jobs, MAX_STREAMED_BYTES, openFile, runCommand, runTool, startJob, WORKSPACE_ROOT } from "./tools.js";

/** This server's, the browser tools' and the Playwright MCP server's behind it; a test gives its own. */
const [PORT, BROWSER_PORT, PLAYWRIGHT_PORT] = [8888, 8931, 8932].map((port, i) => Number(process.argv[2 + i] ?? port)) as [number, number, number];

interface ExecuteRequestBody {
  command?: unknown;
  timeoutMs?: unknown;
}

interface ExecuteResponseBody {
  stdout: string;
  stderr: string;
  exit_code: number;
}

interface FileEntryResponse {
  name: string;
  size: number;
  type: "file" | "directory";
  mod_time: number;
}

const app = express();

// Who calls, before a body is read; then whether it is the body they signed.
app.use((request, response, next) => {
  const signed = fromRuntime(request, PORT);
  if (!signed) {
    jsonError(response, 401, "Unauthorized");
    return;
  }
  // Stays undefined for no body. Any other is read as JSON, whatever type it says it is, so none goes unchecked.
  let asSigned: boolean | undefined;
  express.json({ limit: MAX_BODY_BYTES, type: () => true, verify: (_request, _response, body) => { asSigned = signed(body); } })(request, response, (error?: unknown) => {
    if (error) next(error);
    else if (asSigned ?? signed(Buffer.alloc(0))) next();
    else jsonError(response, 401, "Unauthorized");
  });
});

function jsonError(response: Response, status: number, message: string): void {
  response.status(status).json({ message });
}

function resolveWorkspacePath(requestPath: string): string {
  const normalizedPath = requestPath.replace(/^\/+/, "");
  const resolvedPath = path.resolve(WORKSPACE_ROOT, normalizedPath);
  const relativePath = path.relative(WORKSPACE_ROOT, resolvedPath);

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error("Access denied: Path must be within /workspace");
  }

  return resolvedPath;
}

async function ensureWithinWorkspace(resolvedPath: string): Promise<string> {
  const workspaceRoot = await realpath(WORKSPACE_ROOT);
  const realResolvedPath = await realpath(resolvedPath);
  const relativePath = path.relative(workspaceRoot, realResolvedPath);

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error("Access denied: Path must be within /workspace");
  }

  return realResolvedPath;
}

async function resolveExistingWorkspacePath(requestPath: string): Promise<string> {
  return ensureWithinWorkspace(resolveWorkspacePath(requestPath));
}

function getRoutePath(request: Request): string {
  const wildcardPath = request.params[0];
  if (typeof wildcardPath === "string") {
    return wildcardPath;
  }

  return "";
}

// Sandbox-side service-discovery endpoint. Read by xyne-claw via the
// kata-sdk's session.request('/services') so it can decide which port
// to send X-Sandbox-Port for tools like sandbox-pw__* (browser) and
// gate on backend/dashboard markers without scraping log files. All disk
// reads are async (node:fs/promises) — never blocks the event loop.
app.get("/services", async (_request, response) => {
  async function read(p: string): Promise<string | null> {
    try {
      return (await readFile(p, "utf8")).trim();
    } catch {
      return null;
    }
  }
  const [
    cdpUp,
    pwMcpUp,
    servicesUp, backendUp, dashboardUp,
    prebakeDone,
  ] = await Promise.all([
    read("/tmp/cdp-up"),         // chromium answers on its loopback port
    read("/tmp/pw-mcp-up"),      // the Playwright MCP server answers
    read("/tmp/services-up"),    // postgres :5433, redis :6379, zero :4848
    read("/tmp/backend-up"),     // backend :3001
    read("/tmp/dashboard-up"),   // dashboard :5173
    read("/tmp/prebake-done"),   // npm ci × 3 + nix build complete
  ]);
  response.json({
    prebakeDone: prebakeDone !== null,
    services:    { up: servicesUp  !== null }, // ports baked into repo-config (5433/6379/4848)
    backend:     { up: backendUp   !== null, port: 3001 },
    dashboard:   { up: dashboardUp !== null, port: 5173 },
    cdp:         { up: cdpUp       !== null },
    playwrightMcp: { up: cdpUp !== null && pwMcpUp !== null, port: BROWSER_PORT },
  });
});

app.get("/", (_request, response) => {
  response.json({ status: "ok", message: "Kata Workspace Agent is active." });
});

/** A sealed call's own signature, which the router sends with what was in it. */
function checkSealed(request: Request, response: Response, next: NextFunction): void {
  if (fromDataPlane((request.body as { call?: unknown }).call)) next();
  else jsonError(response, 401, "Unauthorized");
}

// A sealed call the sandbox router opened (tools.ts).
app.post("/tool", checkSealed, async (request: Request, response: Response) => {
  const { tool, args, timeoutSeconds } = request.body as { tool?: unknown; args?: unknown; timeoutSeconds?: unknown };
  const result = await runTool(tool, args, typeof timeoutSeconds === "number" ? timeoutSeconds * 1000 : undefined);
  if (!result) {
    jsonError(response, 400, "Unknown tool.");
    return;
  }
  response.json(result);
});

// A file to deliver, as a stream: what it is in x-file (base64url JSON), its bytes as the body.
app.post("/file", checkSealed, async (request: Request, response: Response) => {
  const file = await openFile(request.body);
  if ("error" in file) {
    response.status(422).json(file);
    return;
  }
  const { body, ...about } = file;
  // The reader may have left while the file was opened: no close comes then.
  if (response.destroyed) {
    body.destroy();
    return;
  }
  response.setHeader("Content-Type", "application/octet-stream");
  response.setHeader("X-File", Buffer.from(JSON.stringify(about)).toString("base64url"));
  // A read that fails closes the connection, so what was sent is never taken for the whole file.
  body.on("error", () => response.destroy());
  response.on("close", () => body.destroy());
  body.pipe(response);
});

app.post("/execute", async (request: Request<unknown, unknown, ExecuteRequestBody>, response: Response<ExecuteResponseBody | { message: string }>) => {
  if (typeof request.body.command !== "string" || request.body.command.trim().length === 0) {
    jsonError(response, 400, "Command must be a non-empty string.");
    return;
  }

  // Never a blocking call: every other request waits for it.
  try {
    const { timeoutMs } = request.body;
    const { stdout, stderr, exitCode } = await runCommand(request.body.command, typeof timeoutMs === "number" ? timeoutMs : DEFAULT_COMMAND_MS);
    response.json({ stdout, stderr, exit_code: exitCode });
  } catch {
    jsonError(response, 500, "Failed to execute command.");
  }
});

app.post("/execute/detached", (request: Request<unknown, unknown, ExecuteRequestBody>, response: Response) => {
  if (typeof request.body.command !== "string" || request.body.command.trim().length === 0) {
    jsonError(response, 400, "Command must be a non-empty string.");
    return;
  }

  try {
    response.status(202).json({ jobId: startJob(request.body.command, jobs) });
  } catch (error) {
    jsonError(response, 503, (error as Error).message);
  }
});

app.get("/jobs/:jobId", (request: Request<{ jobId: string }>, response: Response) => {
  const job = jobs.get(request.params.jobId);

  if (!job) {
    jsonError(response, 404, "Job not found.");
    return;
  }

  response.json(job);
});

async function list(requestPath: string, response: Response, next: NextFunction): Promise<void> {
  try {
    const targetPath = await resolveExistingWorkspacePath(requestPath);
    if (!(await stat(targetPath)).isDirectory()) {
      jsonError(response, 404, "Path is not a directory.");
      return;
    }

    const entries = await readdir(targetPath, { withFileTypes: true });
    const result: FileEntryResponse[] = [];

    for (const entry of entries) {
      const entryStats = await stat(path.join(targetPath, entry.name));
      result.push({
        name: entry.name,
        size: entryStats.size,
        type: entry.isDirectory() ? "directory" : "file",
        mod_time: entryStats.mtimeMs / 1000,
      });
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
}

async function exists(requestPath: string, response: Response, next: NextFunction): Promise<void> {
  try {
    await resolveExistingWorkspacePath(requestPath);
    response.json({ exists: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      response.json({ exists: false });
      return;
    }

    next(error);
  }
}

async function read(filePath: unknown, response: Response, next: NextFunction): Promise<void> {
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    jsonError(response, 400, "path must be a non-empty string.");
    return;
  }

  try {
    const buffer = await bytesOf(filePath.trim(), MAX_STREAMED_BYTES);
    response.json({ content: buffer.toString("base64"), encoding: "base64" });
  } catch (error) {
    next(error);
  }
}

// kata-sdk names the path in the body; an older one, in the URL.
const bodyPath = (request: Request<unknown, unknown, { path?: unknown }>): unknown => request.body.path;
app.post("/list", (request, response, next) => void list(String(bodyPath(request) ?? ""), response, next));
app.post("/exists", (request, response, next) => void exists(String(bodyPath(request) ?? ""), response, next));
app.post("/read", (request, response, next) => void read(bodyPath(request), response, next));
app.get(["/list", "/list/*"], (request, response, next) => void list(getRoutePath(request), response, next));
app.get(["/exists", "/exists/*"], (request, response, next) => void exists(getRoutePath(request), response, next));
app.get("/read", (request, response, next) => void read(request.query["path"], response, next));

interface WriteRequestBody {
  path?: unknown;
  content?: unknown;
  encoding?: unknown;
}

app.post("/write", async (request: Request<unknown, unknown, WriteRequestBody>, response: Response) => {
  if (typeof request.body.path !== "string" || request.body.path.trim().length === 0) {
    jsonError(response, 400, "path must be a non-empty string.");
    return;
  }
  if (typeof request.body.content !== "string") {
    jsonError(response, 400, "content must be a string.");
    return;
  }

  try {
    const targetPath = request.body.path.trim();
    const encoding = request.body.encoding === "base64" ? "base64" : "utf8";
    const buffer = Buffer.from(request.body.content, encoding);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, buffer);
    response.json({ path: targetPath, written: true });
  } catch (error) {
    jsonError(response, 500, error instanceof Error ? error.message : "Failed to write file.");
  }
});

app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  if (error instanceof Error && error.message.startsWith("Access denied:")) {
    jsonError(response, 403, error.message);
    return;
  }

  if (error instanceof Error && "code" in error && error.code === "ENOENT") {
    jsonError(response, 404, "Path not found.");
    return;
  }

  if (error instanceof SyntaxError) {
    jsonError(response, 400, "Invalid JSON body.");
    return;
  }

  const message = error instanceof Error ? error.message : "Internal server error.";
  jsonError(response, 500, message);
});

await mkdir(WORKSPACE_ROOT, { recursive: true });

app.listen(PORT, () => {
  console.log(`Kata Workspace Agent listening on port ${PORT}`);
});
// Only the browser tools need it: without it the server stays up.
browserServer(BROWSER_PORT, PLAYWRIGHT_PORT)
  .on("error", (error) => console.error(`The browser tools' port ${BROWSER_PORT} isn't open: ${error.message}`))
  .listen(BROWSER_PORT);
