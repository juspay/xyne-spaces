/**
 * HTTP routes of the MCP service. Every route checks the caller's signed
 * assertion (auth.ts) and responds with a JSON `ServiceResponse`.
 *
 * Who may call what:
 *   data plane   everything, and it is the only caller. claw-auth asks it for what it needs (the
 *                data plane's plane/connect.rs, plane/mcp.rs). `sealed` credentials are refused:
 *                the data plane opens them first.
 *   Spaces       (SPACES_SERVERS) run in this process, never the pool; a call needs the data
 *                plane's call record (`spaces`).
 *   webfetch     (`mcp-builtin`) runs in this process too, with no credentials: the URL is the
 *                model's, filled by the data plane, and the page goes back to it to be sealed.
 */
import { createHash } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { errMsg } from "xyne-claw-shared/mcp/errors";
import { createLogger } from "xyne-claw-shared";
import { SERVICE_ASSERTION_HEADER, type AssertionError, type AssertionVerifier, type CheckedAssertion } from "./auth.js";
import { checkLaunch, checkLaunchAddresses, policyFromEnv, type LaunchPolicy } from "xyne-claw-mcp-common/launch-policy";
import {
  poolCallTool,
  poolEvict,
  poolListTools,
  poolRestart,
  poolStats,
  personOf,
  type PoolTarget,
} from "./pool.js";
import { PoolBusyError } from "./places.js";
import { localSharedState, type CloseMessage, type SharedState } from "./shared-state.js";
import { shapeCallResult, ToolResultError, withExtraCitations } from "xyne-claw-shared/mcp/shape";
import { callBitbucketThrottled } from "./bitbucket-throttle.js";
import { hideValues, parseJson, type Hide } from "./hide-values.js";
import { buildConnectorLaunch, connectorCredentials, type ConnectorSpec, type HttpTemplate } from "xyne-claw-shared/mcp/connectors/launch";
import { callSpacesTool, listSpacesTools, SPACES_SERVERS } from "xyne-claw-shared/mcp/spaces-tools/servers";
import { callWebfetchTool, listWebfetchTools } from "xyne-claw-shared/mcp/webfetch";
import { WEBFETCH_SERVER_TYPE } from "xyne-claw-shared/mcp/webfetch-tools";
import { buildUpstreamBitbucketCitation } from "xyne-claw-mcp-common/connector-tools/bitbucket";
import { buildUpstreamGrafanaCitation, inlineCitationToken } from "xyne-claw-mcp-common/connector-tools/grafana";
import { isGrafanaFamilyType } from "xyne-claw-shared/mcp/connector-tools/index";
import { convertAttachments, fileNameFor, withinLimits } from "xyne-claw-shared/attachments";
import { inMemory } from "xyne-claw-shared/mcp/spaces-tools/attachment-text";
import { withReaderCall } from "xyne-claw-shared/reader";
import { parseLane } from "xyne-claw-shared/mcp/spaces-transit-lane";
import {
  LaunchRequiredError,
  MCP_SERVICE_PATHS,
  SPACES_HOST_OPS,
  type DispatchFlags,
  type LaunchSpec,
  type EvictRequest,
  type FileToRead,
  type RestartRequest,
  type ServiceResponse,
  type SessionTarget,
  type SpacesCall,
  type SpacesCallRecord,
  type SpacesDispatchReply,
} from "xyne-claw-shared/mcp/protocol";

const log = createLogger("mcp-service");

type RawRequest = Request & { assertion?: CheckedAssertion; caller?: string };

function send<T>(res: Response, status: number, body: ServiceResponse<T>): void {
  res.status(status).json(body);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function parseTarget(v: unknown): SessionTarget | null {
  if (!isRecord(v)) return null;
  const { key, serverType, fingerprint, launch } = v;
  if (typeof key !== "string" || !key || typeof serverType !== "string" || !serverType) return null;
  if (typeof fingerprint !== "string") return null;
  if (launch === undefined) return { key, serverType, fingerprint };
  if (!isRecord(launch)) return null;
  if (launch["transport"] === "http" && typeof launch["url"] === "string" && isRecord(launch["headers"])) {
    return { key, serverType, fingerprint, launch: { transport: "http", url: launch["url"], headers: launch["headers"] as Record<string, string> } };
  }
  if (
    launch["transport"] === "stdio" &&
    typeof launch["cmd"] === "string" &&
    Array.isArray(launch["args"]) &&
    isRecord(launch["env"]) &&
    (launch["files"] === undefined || isRecord(launch["files"]))
  ) {
    const files = launch["files"] as Record<string, unknown> | undefined;
    if (files && Object.values(files).some((v) => typeof v !== "string")) return null;
    return {
      key,
      serverType,
      fingerprint,
      launch: {
        transport: "stdio",
        cmd: launch["cmd"],
        args: (launch["args"] as unknown[]).map(String),
        env: launch["env"] as Record<string, string>,
        ...(files ? { files: files as Record<string, string> } : {}),
      },
    };
  }
  return null;
}

const DATA_PLANE = "xyne-claw-data-plane";

/** JSON with every object's keys sorted, so the same launch always gives the same text. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/**
 * A session's fingerprint, from the launch this service built out of the credentials the dispatch
 * carries (opened by the data plane, or inline ones claw-auth issued), never the one the dispatch names:
 * claw-auth writes every dispatch's key and fingerprint, the data plane's included, so a named
 * fingerprint could point one person's call at another person's live session. A session is reused
 * only by a dispatch that would start it with exactly the same command, env, files, URL and headers.
 */
function launchFingerprint(launch: LaunchSpec): string {
  return `launch:${createHash("sha256").update(stable(launch)).digest("hex")}`;
}

/** The routes each caller may use. */
const CALLER_ROUTES: Record<string, ReadonlySet<string>> = {
  [DATA_PLANE]: new Set([MCP_SERVICE_PATHS.dispatch, MCP_SERVICE_PATHS.fileText, MCP_SERVICE_PATHS.evict, MCP_SERVICE_PATHS.restart]),
};

function parseFlags(v: unknown): DispatchFlags | null {
  if (v === undefined) return {};
  if (!isRecord(v)) return null;
  const { forwardFiles, throttle, upstreamCitation } = v;
  if (forwardFiles !== undefined && typeof forwardFiles !== "boolean") return null;
  if (throttle !== undefined && throttle !== "bitbucket") return null;
  if (upstreamCitation !== undefined && typeof upstreamCitation !== "boolean") return null;
  return {
    ...(forwardFiles ? { forwardFiles } : {}),
    ...(throttle ? { throttle } : {}),
    ...(upstreamCitation ? { upstreamCitation } : {}),
  };
}

/**
 * A dispatch's connector: stored credentials already opened by the data plane (`opened`, only
 * from the data plane), never a handle.
 */
function parseConnector(v: unknown, caller: string | undefined): ConnectorSpec | null {
  if (!isRecord(v) || typeof v["serverType"] !== "string" || !v["serverType"] || !isRecord(v["credentials"])) return null;
  const creds = v["credentials"];
  if (creds["sealed"] !== undefined) return null;
  if (creds["opened"] !== undefined && caller !== DATA_PLANE) return null;
  for (const k of ["opened", "inline"]) if (creds[k] !== undefined && !isRecord(creds[k])) return null;
  const t = v["httpTemplate"];
  if (t !== undefined && !(isRecord(t) && typeof t["url"] === "string" && typeof t["fallbackUrl"] === "string" && isRecord(t["headers"]) && Object.values(t["headers"]).every((h) => typeof h === "string"))) {
    return null;
  }
  return {
    serverType: v["serverType"],
    ...(t !== undefined ? { httpTemplate: t as unknown as HttpTemplate } : {}),
    ...(v["connectorTools"] === true ? { connectorTools: true } : {}),
    credentials: creds as ConnectorSpec["credentials"],
  };
}

const nat = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const strings = (v: unknown): v is Record<string, string> => isRecord(v) && Object.values(v).every((s) => typeof s === "string");
/** Claw user calls as the data plane sealed them, by record entry (`bodies <k>`, `gets <key>`, `download GET <url>`). */
const sealedOk = (v: unknown): v is SpacesCall["sealed"] =>
  isRecord(v) &&
  Object.entries(v).every(
    ([id, e]) =>
      /^(bodies (0|[1-9]\d{0,8})|(gets|download) GET \S+)$/.test(id) &&
      isRecord(e) &&
      typeof e["digest"] === "string" &&
      typeof e["door"] === "string" &&
      (e["body"] === undefined || typeof e["body"] === "string"),
  );
const recorded = (e: unknown): e is Record<string, unknown> => isRecord(e) && nat(e["status"]) && "answer" in e;
const HOST_OPS = new Set<string>([...SPACES_HOST_OPS, "clock"]);

/** The data plane's call record for a Spaces call round; null when any field is off. */
function parseSpaces(v: unknown): SpacesCall | null {
  if (!isRecord(v) || !isRecord(v["record"])) return null;
  const { round, lane, opened, sealed } = v;
  const { gets, bodies, host } = v["record"];
  if (!nat(round) || round < 1 || typeof lane !== "string" || parseLane(lane) === undefined) return null;
  if (!strings(opened) || !sealedOk(sealed)) return null;
  if (!Array.isArray(gets) || !gets.every((e) => recorded(e) && typeof e["key"] === "string" && e["key"].startsWith("GET "))) return null;
  if (!Array.isArray(bodies) || !bodies.every((e) => recorded(e) && nat(e["k"]) && typeof e["method"] === "string" && typeof e["path"] === "string" && typeof e["digest"] === "string")) return null;
  if (!Array.isArray(host) || !host.every((e) => recorded(e) && nat(e["k"]) && HOST_OPS.has(e["op"] as string))) return null;
  return { round, lane, opened, sealed, record: { gets, bodies, host } as SpacesCallRecord };
}

/** The Grafana Explore / Bitbucket PR link for an upstream call, from the connection's URL. */
function upstreamCitation(serverType: string, tool: string, args: Record<string, unknown>, credentials: Record<string, unknown>): unknown {
  if (isGrafanaFamilyType(serverType) && !tool.startsWith("grafana-")) {
    const url = (credentials["url"] ?? credentials["baseUrl"] ?? credentials["grafanaUrl"]) as string | undefined;
    return url ? buildUpstreamGrafanaCitation(url, tool, args) : null;
  }
  if (serverType === "bitbucket") {
    const base = String(credentials["baseUrl"] ?? "").replace(/\/+$/, "");
    return base ? buildUpstreamBitbucketCitation(base, tool, args) : null;
  }
  return null;
}

/** An error for the log: its type and codes. Its text may hold what the connection's tools read, and goes to the caller. */
function errorKind(err: unknown): string {
  if (!(err instanceof Error)) return "error";
  const codes = [err, err.cause].map((e) => (e as { code?: unknown } | undefined)?.code).filter((code) => typeof code === "string" || typeof code === "number");
  return [err.name, ...codes].join(" ");
}

/** `hide` takes the connection's credential values out of the error: a server or a client can repeat them. */
function handleError(res: Response, err: unknown, label: string, hide: Hide): void {
  if (err instanceof LaunchRequiredError) {
    send(res, 409, { ok: false, code: "launch-required", error: err.message });
    return;
  }
  if (err instanceof PoolBusyError) {
    log.warn(`[mcp-service] ${label} refused: every server is busy`);
    send(res, 429, { ok: false, code: "unavailable", error: err.message });
    return;
  }
  const error = hide(errMsg(err));
  log.warn(`[mcp-service] ${label} failed (${errorKind(err)})`);
  log.debug(`[mcp-service] ${label}: ${error}`);
  send(res, 502, { ok: false, code: "tool-error", error });
}

/** Responds 403 when the launch spec fails the launch policy. */
/** checkLaunch, or a replacement that also lets a test's fixture server through. */
export type LaunchCheck = (spec: LaunchSpec, policy: LaunchPolicy) => string | null;

async function launchRefused(res: Response, req: Request, target: SessionTarget, policy: LaunchPolicy, check: LaunchCheck, hide: Hide): Promise<boolean> {
  if (!target.launch) return false;
  const refused = check(target.launch, policy) ?? (await checkLaunchAddresses(target.launch, policy));
  if (!refused) return false;
  const reason = hide(refused);
  log.warn(`[mcp-service] refused launch for ${target.serverType} from ${(req as RawRequest).caller ?? "?"}: ${reason}`);
  send(res, 403, { ok: false, code: "launch-not-allowed", error: `launch not allowed: ${reason}` });
  return true;
}

const closeSessions = (message: CloseMessage): Promise<number> =>
  "evict" in message ? poolEvict(message.evict) : poolRestart(message.restart.serverType);

/** Aborted when the caller ends the connection: it waits for nothing any more, so its call ends too. */
function leaving(req: Request, res: Response): AbortSignal {
  const gone = new AbortController();
  const leave = () => void (res.writableEnded || gone.abort());
  res.on("close", leave);
  // It may have left already, while the assertion was checked.
  if (req.socket.destroyed) leave();
  return gone.signal;
}

/** The largest file read for a run. */
const MAX_FILE = "50mb";
const rawFile = express.raw({ type: () => true, limit: MAX_FILE });

export function createMcpServiceApp(
  verifier: AssertionVerifier,
  policy: LaunchPolicy = policyFromEnv(),
  check: LaunchCheck = checkLaunch,
  shared: Pick<SharedState, "announceClose" | "onClose"> = localSharedState(),
): express.Express {
  shared.onClose(closeSessions);

  const app = express();
  app.disable("x-powered-by");

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, ...poolStats() });
  });

  const refuse = (req: Request, res: Response, error: AssertionError): void => {
    if (error === "unavailable") return send(res, 503, { ok: false, code: "unavailable", error: "Service authentication unavailable" });
    log.warn(`[mcp-service] rejected ${req.method} ${req.path} (${error})`);
    send(res, 401, { ok: false, code: "unauthorized", error: "Unauthorized" });
  };

  // The caller first, then its body: read whole, matched to the assertion, and only then parsed.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const assertion = verifier.check(req.headers[SERVICE_ASSERTION_HEADER], { method: req.method, path: req.path });
    // The connection closes with the refusal: its body stays unread.
    if (typeof assertion === "string") return refuse(req, res.set("connection", "close"), assertion);
    if (!CALLER_ROUTES[assertion.caller]?.has(req.path)) {
      log.warn(`[mcp-service] ${assertion.caller} may not call ${req.method} ${req.path}`);
      return send(res.set("connection", "close"), 403, { ok: false, code: "unauthorized", error: "Not allowed for this caller" });
    }
    (req as RawRequest).assertion = assertion;
    next();
  });
  app.post(MCP_SERVICE_PATHS.fileText, (req: Request, res: Response, next: NextFunction) => void readRunFile(req, res).catch(next));
  app.use(express.raw({ type: () => true, limit: process.env["MCP_SERVICE_BODY_LIMIT"] ?? "25mb" }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    const { assertion } = req as RawRequest;
    if (!assertion) return refuse(req, res, "missing");
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    verifier.take(assertion, raw).then((error) => {
      if (error) return refuse(req, res, error);
      const body = raw.length > 0 ? parseJson(raw.toString("utf8")) : {};
      if (!isRecord(body)) return send(res, 400, { ok: false, code: "bad-request", error: "the body must be a JSON object" });
      req.body = body;
      (req as RawRequest).caller = assertion.caller;
      next();
    }).catch(next);
  });

  /**
   * A file a run was given, as its text files. The body is the file; what it is and who it is for
   * are in the assertion. It is read in a process of its own, and a file that can't be read is a text
   * that says so.
   */
  async function readRunFile(req: Request, res: Response): Promise<void> {
    const { assertion } = req as RawRequest;
    const file = assertion?.file;
    if (!assertion || !isRecord(file) || typeof file["name"] !== "string" || typeof file["mimeType"] !== "string" || typeof file["person"] !== "string") {
      return send(res.set("connection", "close"), 400, { ok: false, code: "bad-request", error: "the assertion must say what the file is" });
    }
    const { name: fileName, mimeType, person } = file as unknown as FileToRead;
    const signal = leaving(req, res);
    let release: () => void;
    try {
      release = await inMemory.take(person, signal);
    } catch (err) {
      return send(res.set("connection", "close"), 429, { ok: false, code: "unavailable", error: errMsg(err) });
    }
    try {
      await new Promise<void>((resolve, reject) => rawFile(req, res, (err?: unknown) => (err ? reject(err as Error) : resolve())));
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const error = await verifier.take(assertion, body);
      if (error) return refuse(req, res, error);
      const read = await withReaderCall({ person, signal }, () => convertAttachments([{ fileName, mimeType, data: body.toString("base64") }], () => {}));
      send(res, 200, { ok: true, result: { files: withinLimits(read.derivedContextFiles.map((f) => ({ name: fileNameFor(f.path), text: f.content }))) } });
    } finally {
      release();
    }
  }

  // A call or listing: the launch is built here from the connector and its credentials (opened
  // by the data plane, or issued by claw-auth); a call's result is shaped by the dispatch's flags.
  app.post(MCP_SERVICE_PATHS.dispatch, async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const session = parseTarget(body["session"]);
    const connector = parseConnector(body["connector"], (req as RawRequest).caller);
    const flags = parseFlags(body["flags"]);
    const action = body["action"] ?? "call";
    const tool = body["tool"];
    const rawArgs = body["arguments"];
    if (
      !session ||
      session.launch ||
      !connector ||
      !flags ||
      (action !== "call" && action !== "list") ||
      typeof tool !== "string" ||
      (action === "call" && !tool) ||
      (rawArgs !== undefined && !isRecord(rawArgs))
    ) {
      return send(res, 400, { ok: false, code: "bad-request", error: "invalid dispatch" });
    }
    const caller = (req as RawRequest).caller;
    // set by the assertion check above every route; without it no session is the caller's own
    if (!caller) return send(res, 403, { ok: false, code: "unauthorized", error: "Unauthorized" });
    const spacesServer = Object.hasOwn(SPACES_SERVERS, connector.serverType);
    if (body["spaces"] !== undefined && (caller !== DATA_PLANE || !spacesServer)) {
      return send(res, 400, { ok: false, code: "bad-request", error: "spaces is only for the data plane's Spaces calls" });
    }
    const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
    const gone = leaving(req, res);
    if (connector.serverType === WEBFETCH_SERVER_TYPE) {
      if (action === "list") return send(res, 200, { ok: true, result: { tools: listWebfetchTools() } });
      if (caller !== DATA_PLANE) return send(res, 403, { ok: false, code: "unauthorized", error: "webfetch runs only for the data plane" });
      try {
        const result = await callWebfetchTool(tool, args, gone);
        send(res, 200, { ok: true, result: shapeCallResult(result, { tool, serverType: WEBFETCH_SERVER_TYPE, forwardFiles: false }, () => {}) });
      } catch {
        // The error can name the URL: only that it failed.
        send(res, 502, { ok: false, code: "tool-error", error: `${tool} failed` });
      }
      return;
    }
    const credentials = connectorCredentials(connector);
    // Until the values are known nothing of an error is shown.
    let hide: Hide = () => "the credentials can't be read";
    let launch: LaunchSpec;
    try {
      hide = hideValues(credentials);
      launch = buildConnectorLaunch(connector, credentials);
      // Its headers too: one can join several values (Basic).
      if (launch.transport === "http") hide = hideValues(credentials, launch.headers);
    } catch (err) {
      return send(res, 400, { ok: false, code: "bad-request", error: hide(errMsg(err)) });
    }
    const meta = isRecord(body["meta"]) ? body["meta"] : undefined;
    if (spacesServer) {
      const serverType = connector.serverType;
      if (action === "list") {
        try {
          send(res, 200, { ok: true, result: { tools: listSpacesTools(serverType, launch) } });
        } catch (err) {
          handleError(res, err, `list ${serverType}`, hide);
        }
        return;
      }
      if (caller !== DATA_PLANE) return send(res, 403, { ok: false, code: "unauthorized", error: "Spaces tools run only for the data plane" });
      const spaces = parseSpaces(body["spaces"]);
      if (!spaces) return send(res, 400, { ok: false, code: "bad-request", error: "invalid spaces call record" });
      try {
        const round = await withReaderCall({ person: personOf(session.key), signal: gone }, () => callSpacesTool(serverType, launch, tool, args, meta, spaces));
        const reply: SpacesDispatchReply =
          "needs" in round
            ? { ok: true, needs: round.needs }
            : {
                ok: true,
                result: shapeCallResult(round.result, { tool, serverType, forwardFiles: flags.forwardFiles === true }, (names) =>
                  log.warn(`[mcp-service] dropped ${names.length} binary file(s) from ${serverType}/${tool}: forwardFiles is off`),
                ),
              };
        res.status(200).json(reply);
      } catch (err) {
        const httpStatus = err instanceof ToolResultError ? err.httpStatus : undefined;
        // The message may carry Spaces data: it goes to the data plane only, never to the log.
        if (!(err instanceof ToolResultError)) log.warn(`[mcp-service] Spaces call ${serverType}/${tool} failed`);
        send(res, 502, { ok: false, code: "tool-error", error: hide(errMsg(err)), ...(httpStatus !== undefined ? { httpStatus } : {}) });
      }
      return;
    }
    const target: PoolTarget = { ...session, fingerprint: launchFingerprint(launch), launch, hide };
    if (await launchRefused(res, req, target, policy, check, hide)) return;
    if (action === "list") {
      try {
        send(res, 200, { ok: true, result: { tools: await poolListTools(target, caller, gone) } });
      } catch (err) {
        handleError(res, err, `list ${target.serverType}`, hide);
      }
      return;
    }
    const call = async () =>
      shapeCallResult(
        await poolCallTool(target, caller, tool, args, meta, gone),
        { tool, serverType: target.serverType, forwardFiles: flags.forwardFiles === true },
        (names) => log.warn(`[mcp-service] dropped ${names.length} binary file(s) from ${target.serverType}/${tool}: forwardFiles is off`),
      );
    try {
      const shaped = flags.throttle === "bitbucket" ? await callBitbucketThrottled(target.key, launch, tool, policy, call) : await call();
      const citation = flags.upstreamCitation ? upstreamCitation(target.serverType, tool, args, credentials) : null;
      send(res, 200, { ok: true, result: withExtraCitations(shaped, citation ? [citation] : undefined, inlineCitationToken(1)) });
    } catch (err) {
      // A failed tool and a failed call both come back as tool-error, as claw-auth's
      // /mcp/call reported them before.
      if (err instanceof ToolResultError) {
        send(res, 502, { ok: false, code: "tool-error", error: hide(err.message) });
        return;
      }
      handleError(res, err, `dispatch ${target.serverType}/${tool}`, hide);
    }
  });

  /** Here first, then on the other pods. `closed` counts this pod's own. */
  const closeEverywhere = async (res: Response, message: CloseMessage): Promise<void> => {
    const closed = await closeSessions(message);
    try {
      await shared.announceClose(message);
    } catch (err) {
      log.error(`[mcp-service] other pods not told to close sessions: ${errMsg(err)}`);
      return send(res, 503, { ok: false, code: "unavailable", error: "sessions closed on one pod only" });
    }
    send(res, 200, { ok: true, result: { closed } });
  };

  app.post(MCP_SERVICE_PATHS.evict, async (req, res) => {
    const body = req.body as EvictRequest;
    const scopedKeys = Array.isArray(body.scopedKeys) ? body.scopedKeys.filter((k): k is string => typeof k === "string" && !!k) : [];
    const prefixes = Array.isArray(body.prefixes) ? body.prefixes.filter((k): k is string => typeof k === "string" && !!k) : [];
    await closeEverywhere(res, { evict: { scopedKeys, prefixes } });
  });

  app.post(MCP_SERVICE_PATHS.restart, async (req, res) => {
    const body = req.body as RestartRequest;
    const serverType = typeof body.serverType === "string" && body.serverType ? body.serverType : undefined;
    await closeEverywhere(res, { restart: serverType ? { serverType } : {} });
  });

  return app;
}
