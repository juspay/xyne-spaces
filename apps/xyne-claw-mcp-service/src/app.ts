/**
 * HTTP routes of the MCP service. Every route checks the caller's signed
 * assertion (auth.ts) and responds with a JSON `ServiceResponse`.
 *
 * Who may call what:
 *   data plane   /v1/tools/dispatch only: a call or listing on a connection, as claw-auth
 *                decided it (flags), with the stored credentials the data plane opened.
 *   claw-auth    evict and restart; and dispatch with `inline` credentials only (ones it
 *                issued itself, or a person's just-typed ones it is verifying before it seals
 *                them). It can never name a stored connection here: `sealed` is refused from
 *                every caller and `opened` from claw-auth.
 */
import express, { type NextFunction, type Request, type Response } from "express";
import { errMsg } from "xyne-claw-shared/mcp/errors";
import { createLogger } from "xyne-claw-shared";
import { AssertionVerifier, SERVICE_ASSERTION_HEADER } from "./auth.js";
import { checkLaunch, checkLaunchAddresses, policyFromEnv, type LaunchPolicy } from "xyne-claw-mcp-common/launch-policy";
import {
  poolCallTool,
  poolEvict,
  poolListTools,
  poolRestart,
  poolStats,
} from "./pool.js";
import { shapeCallResult, ToolResultError, withExtraCitations } from "xyne-claw-shared/mcp/shape";
import { callBitbucketThrottled } from "./bitbucket-throttle.js";
import { buildConnectorLaunch, connectorCredentials, type ConnectorSpec, type HttpTemplate } from "xyne-claw-shared/mcp/connectors/launch";
import { buildUpstreamBitbucketCitation } from "xyne-claw-mcp-common/connector-tools/bitbucket";
import { buildUpstreamGrafanaCitation, inlineCitationToken } from "xyne-claw-mcp-common/connector-tools/grafana";
import { isGrafanaFamilyType } from "xyne-claw-shared/mcp/connector-tools/index";
import {
  LaunchRequiredError,
  MCP_SERVICE_PATHS,
  type DispatchFlags,
  type LaunchSpec,
  type EvictRequest,
  type RestartRequest,
  type ServiceResponse,
  type SessionTarget,
} from "xyne-claw-shared/mcp/protocol";

const log = createLogger("mcp-service");

type RawRequest = Request & { rawBody?: Buffer; caller?: string };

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

/** The routes each caller may use. */
const CALLER_ROUTES: Record<string, ReadonlySet<string>> = {
  [DATA_PLANE]: new Set([MCP_SERVICE_PATHS.dispatch]),
  "xyne-claw-auth": new Set([MCP_SERVICE_PATHS.dispatch, MCP_SERVICE_PATHS.evict, MCP_SERVICE_PATHS.restart]),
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
  for (const k of ["opened", "inline", "defaults"]) if (creds[k] !== undefined && !isRecord(creds[k])) return null;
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

function handleError(res: Response, err: unknown, label: string): void {
  if (err instanceof LaunchRequiredError) {
    send(res, 409, { ok: false, code: "launch-required", error: err.message });
    return;
  }
  log.warn(`[mcp-service] ${label} failed: ${errMsg(err)}`);
  send(res, 502, { ok: false, code: "tool-error", error: errMsg(err) });
}

/** Responds 403 when the launch spec fails the launch policy. */
/** checkLaunch, or a replacement that also lets a test's fixture server through. */
export type LaunchCheck = (spec: LaunchSpec, policy: LaunchPolicy) => string | null;

async function launchRefused(res: Response, req: Request, target: SessionTarget, policy: LaunchPolicy, check: LaunchCheck): Promise<boolean> {
  if (!target.launch) return false;
  const reason = check(target.launch, policy) ?? (await checkLaunchAddresses(target.launch, policy));
  if (!reason) return false;
  log.warn(`[mcp-service] refused launch for ${target.serverType} from ${(req as RawRequest).caller ?? "?"}: ${reason}`);
  send(res, 403, { ok: false, code: "launch-not-allowed", error: `launch not allowed: ${reason}` });
  return true;
}

export function createMcpServiceApp(
  verifier: AssertionVerifier,
  policy: LaunchPolicy = policyFromEnv(),
  check: LaunchCheck = checkLaunch,
): express.Express {
  const app = express();
  app.disable("x-powered-by");

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, ...poolStats() });
  });

  // Keeps the raw body for the body-hash check.
  app.use(
    express.json({
      limit: process.env["MCP_SERVICE_BODY_LIMIT"] ?? "25mb",
      verify: (req, _res, buf) => {
        (req as RawRequest).rawBody = Buffer.from(buf);
      },
    }),
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    const result = verifier.verify(req.headers[SERVICE_ASSERTION_HEADER], {
      method: req.method,
      path: req.path,
      body: (req as RawRequest).rawBody ?? Buffer.alloc(0),
    });
    if (typeof result === "string") {
      log.warn(`[mcp-service] rejected ${req.method} ${req.path} (${result})`);
      send(res, 401, { ok: false, code: "unauthorized", error: "Unauthorized" });
      return;
    }
    if (!CALLER_ROUTES[result.caller]?.has(req.path)) {
      log.warn(`[mcp-service] ${result.caller} may not call ${req.method} ${req.path}`);
      send(res, 403, { ok: false, code: "unauthorized", error: "Not allowed for this caller" });
      return;
    }
    (req as RawRequest).caller = result.caller;
    next();
  });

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
    const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
    const credentials = connectorCredentials(connector);
    let launch: LaunchSpec;
    try {
      launch = buildConnectorLaunch(connector, credentials);
    } catch (err) {
      return send(res, 400, { ok: false, code: "bad-request", error: errMsg(err) });
    }
    const target: SessionTarget = { ...session, launch };
    if (await launchRefused(res, req, target, policy, check)) return;
    if (action === "list") {
      try {
        send(res, 200, { ok: true, result: { tools: await poolListTools(target) } });
      } catch (err) {
        handleError(res, err, `list ${target.serverType}`);
      }
      return;
    }
    const meta = isRecord(body["meta"]) ? body["meta"] : undefined;
    const call = async () =>
      shapeCallResult(
        await poolCallTool(target, tool, args, meta),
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
        send(res, 502, { ok: false, code: "tool-error", error: err.message });
        return;
      }
      handleError(res, err, `dispatch ${target.serverType}/${tool}`);
    }
  });

  app.post(MCP_SERVICE_PATHS.evict, async (req, res) => {
    const body = req.body as EvictRequest;
    const scopedKeys = Array.isArray(body.scopedKeys) ? body.scopedKeys.filter((k): k is string => typeof k === "string" && !!k) : [];
    const prefixes = Array.isArray(body.prefixes) ? body.prefixes.filter((k): k is string => typeof k === "string" && !!k) : [];
    send(res, 200, { ok: true, result: { closed: await poolEvict({ scopedKeys, prefixes }) } });
  });

  app.post(MCP_SERVICE_PATHS.restart, async (req, res) => {
    const body = req.body as RestartRequest;
    const serverType = typeof body.serverType === "string" && body.serverType ? body.serverType : undefined;
    send(res, 200, { ok: true, result: { closed: await poolRestart(serverType) } });
  });

  return app;
}
