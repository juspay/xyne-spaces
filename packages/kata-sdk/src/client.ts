import { randomBytes } from "node:crypto";
import { CustomObjectsApi, KubeConfig } from "@kubernetes/client-node";
import { answered, deleteClaim, deleteForGood, GROUP, isRefusal, logNotDeleted, ownedClaims, SANDBOX_CLAIMS_PLURAL, VERSION } from "./claims.js";
import { DEFAULT_IDLE_TIMEOUT_MS, Session } from "./session.js";
import type { CreateSessionOptions, ExecResult, FoundSession, KataClientOptions, SandboxCallSigner, SessionConstructorOptions } from "./types.js";

const SANDBOXES_GROUP = "agents.x-k8s.io";
const SANDBOXES_PLURAL = "sandboxes";
const DEFAULT_NAMESPACE = "xyne-apps";
const DEFAULT_TEMPLATE = "kata-workspace-template";
const DEFAULT_SESSION_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_READY_TIMEOUT_MS = 120 * 1000;
/** The longest a sandbox lives, used or not, and so the longest idle timeout. */
const MAX_SESSION_MS = 24 * 60 * 60 * 1000;
const ONE_SHOT_COMMAND_TIMEOUT_MS = 60 * 1000;
/** Past the ready wait and the command, so the claim's shutdownTime never cuts a one-shot short. */
export const LIFETIME_SLACK_MS = 5 * 60 * 1000;
// Minimum spacing between SandboxClaim creations of one template, by all clients of this process.
// SandboxClaims CoW-clone off the template's source VolumeSnapshot; GCP
// throttles per-source-snapshot CreateVolume ops, so bursts trip a
// self-sustaining retry loop. 10s spacing keeps callers under the budget.
const DEFAULT_MIN_CREATE_SPACING_MS = 10_000;
/**
 * The longest one waits for its turn, as long as a slow sandbox takes to start. That is 60 ahead of
 * it for one template, more than the cluster runs at once.
 */
const MAX_CREATE_WAIT_MS = 10 * 60 * 1000;
/** A create without an answer may still arrive after its deletion. */
const LATE_CREATE_MS = 30_000;
/** Wall-clock time (ms since epoch) at which the next claim may be made, by namespace and template. */
const nextCreateAllowedTime = new Map<string, number>();
/** Claim annotation that carries the signed list of repositories the sandbox may use through the git-gateway. */
export const GIT_SCOPE_ANNOTATION = "xyne.ai/git-scope";
/** Labels on the claim of a sandbox made for an owner (CreateSessionOptions.owner). */
const OWNER_LABEL = "xyne.ai/sandbox-owner";
const IDLE_LABEL = "xyne.ai/sandbox-idle-ms";

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** A time a caller asked for, at most MAX_SESSION_MS. */
export function durationMs(name: "timeoutMs" | "idleTimeoutMs" | "readyTimeoutMs", value: number): number {
  const ms = Number(value);
  // no wait at all is a wait too; no life isn't
  if (!(ms > 0) && !(name === "readyTimeoutMs" && ms === 0)) throw new Error(`${name} must be a positive number of milliseconds.`);
  return Math.min(ms, MAX_SESSION_MS);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getNestedString(value: unknown, keys: string[]): string | undefined {
  let current: unknown = value;

  for (const key of keys) {
    if (!isRecord(current)) {
      return undefined;
    }

    current = current[key];
  }

  return typeof current === "string" ? current : undefined;
}

function isSandboxReady(body: unknown): boolean {
  if (!isRecord(body)) return false;
  const status = body["status"];
  if (!isRecord(status)) return false;
  const conditions = status["conditions"];
  if (!Array.isArray(conditions)) return false;
  return conditions.some(
    (c) => isRecord(c) && c["type"] === "Ready" && c["status"] === "True",
  );
}

function randomHex(length: number): string {
  return randomBytes(Math.ceil(length / 2)).toString("hex").slice(0, length);
}

function createKubeClient(): CustomObjectsApi {
  const config = new KubeConfig();

  // loadFromDefault supports both execution modes: it reads KUBECONFIG or
  // ~/.kube/config for local development, and falls back to the mounted
  // service-account credentials when running inside Kubernetes (it calls
  // loadFromCluster itself once it sees the service-account token file).
  // Calling loadFromCluster first and catching does not work: it only records
  // the token/CA file *paths* without reading them and always sets a current
  // context, so off-cluster it cannot throw, the catch never runs, and we end
  // up with a client aimed at https://undefined:undefined that only fails on
  // the first API request.
  config.loadFromDefault();

  return config.makeApiClient(CustomObjectsApi);
}

export class KataClient {
  private readonly routerUrl: string;
  private readonly namespace: string;
  private readonly template: string;
  private readonly k8sClient: CustomObjectsApi;
  private readonly signCall: SandboxCallSigner | undefined;
  private readonly minCreateSpacingMs: number;

  constructor(options: KataClientOptions) {
    this.routerUrl = options.routerUrl.replace(/\/$/, "");
    this.namespace = options.namespace ?? DEFAULT_NAMESPACE;
    this.template = options.template ?? DEFAULT_TEMPLATE;
    this.minCreateSpacingMs =
      options.minCreateSpacingMs ?? DEFAULT_MIN_CREATE_SPACING_MS;
    this.k8sClient = options.k8sClient ?? createKubeClient();
    this.signCall = options.signCall;
  }

  // Each caller advances the template's marker atomically, so concurrent bursts
  // serialize into a 10s-spaced queue instead of all racing to hit GCP at once.
  private async claimCreateSlot(namespace: string, template: string): Promise<void> {
    if (this.minCreateSpacingMs <= 0) return;
    const key = `${namespace}/${template}`;
    const now = Date.now();
    const startAt = Math.max(now, nextCreateAllowedTime.get(key) ?? 0);
    if (startAt - now > MAX_CREATE_WAIT_MS) throw new Error("Too many sandboxes are starting right now. Try again in a few minutes.");
    // Reserve the slot BEFORE awaiting; concurrent callers get sequential
    // slots even if they enter this method at the same tick.
    nextCreateAllowedTime.set(key, startAt + this.minCreateSpacingMs);
    const waitMs = startAt - now;
    if (waitMs > 0) await sleep(waitMs);
  }

  async createSession(options: CreateSessionOptions = {}): Promise<Session> {
    const namespace = options.namespace ?? this.namespace;
    const template = options.template ?? this.template;
    const timeoutMs = durationMs("timeoutMs", options.timeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS);
    const idleTimeoutMs = durationMs("idleTimeoutMs", options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS);
    const readyTimeoutMs = durationMs("readyTimeoutMs", options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
    const claimName = `kata-claim-${randomHex(8)}`;

    await this.claimCreateSlot(namespace, template);

    // The claim's end time is worked out the same way with or without a list.
    // A claim without a list keeps exactly the body it always had.
    const createdAt = Date.now();
    const endTime = new Date(createdAt + timeoutMs);
    const shutdownTime = endTime.toISOString();
    let annotations: Record<string, string> | undefined;
    if (options.gitScope) {
      // ask for the signed list now, before the claim exists. if this throws,
      // we stop here and no claim is created.
      const token = await options.gitScope({ claimName, namespace, template, endTime });
      // an empty answer is a failure too: never create the claim without its list
      if (typeof token !== "string" || token.length === 0) {
        throw new Error(`No git scope was returned for SandboxClaim ${claimName}; the claim was not created.`);
      }
      // the list goes on the claim as the xyne.ai/git-scope annotation, in this
      // same create call, so the claim never exists without it
      annotations = { [GIT_SCOPE_ANNOTATION]: token };
    }

    const labels = options.owner
      ? { ...options.labels?.(), [OWNER_LABEL]: options.owner, [IDLE_LABEL]: String(idleTimeoutMs) }
      : undefined;
    const kept = labels !== undefined;
    if (kept) ownedClaims.add(claimName);

    await answered(`Making SandboxClaim ${claimName}`, (limit) => this.k8sClient.createNamespacedCustomObject({
      group: GROUP,
      version: VERSION,
      namespace,
      plural: SANDBOX_CLAIMS_PLURAL,
      body: {
        apiVersion: `${GROUP}/${VERSION}`,
        kind: "SandboxClaim",
        metadata: {
          name: claimName,
          namespace,
          // only a claim with a list gets the annotation
          ...(annotations ? { annotations } : {}),
          ...(labels ? { labels } : {}),
        },
        spec: {
          sandboxTemplateRef: {
            name: template,
          },
          lifecycle: {
            shutdownPolicy: "Delete",
            shutdownTime,
          },
        },
      },
    }, limit)).catch((err: unknown) => {
      if (isRefusal(err)) ownedClaims.delete(claimName);
      else {
        // there may be a claim, now or in a moment
        void this.deleteClaimQuietly(claimName, namespace, kept);
        if (!kept) setTimeout(() => void this.deleteClaimQuietly(claimName, namespace, kept), LATE_CREATE_MS).unref();
      }
      throw err;
    });

    let sandboxName: string;
    try {
      sandboxName = await this.waitForSandboxAssignment(claimName, namespace, readyTimeoutMs);
      await this.waitForSandboxRunning(sandboxName, namespace, readyTimeoutMs);
    } catch (err) {
      await this.deleteClaimQuietly(claimName, namespace, kept);
      throw err;
    }

    return new Session({
      sandboxId: sandboxName,
      claimName,
      namespace,
      routerUrl: this.routerUrl,
      k8sClient: this.k8sClient,
      ...(this.signCall && { signCall: this.signCall }),
      idleTimeoutMs,
      ...(kept && { kept }),
      createdAt,
      endsAt: endTime.getTime(),
    });
  }

  /** The live sandboxes with an owner (`owner`, or any) that this process neither made nor found. */
  private async otherSandboxes(owner?: string): Promise<{ claimName: string; labels: Record<string, string>; createdAt: number; claim: unknown; options: SessionConstructorOptions }[]> {
    const namespace = this.namespace;
    const list: unknown = await answered("Listing the sandboxes", (limit) => this.k8sClient.listNamespacedCustomObject({
      group: GROUP,
      version: VERSION,
      namespace,
      plural: SANDBOX_CLAIMS_PLURAL,
      labelSelector: owner === undefined ? OWNER_LABEL : `${OWNER_LABEL}=${owner}`,
    }, limit));
    const items = isRecord(list) && Array.isArray(list["items"]) ? (list["items"] as unknown[]) : [];
    return items.flatMap((claim) => {
      const claimName = getNestedString(claim, ["metadata", "name"]);
      const sandboxId = getNestedString(claim, ["status", "sandbox", "name"]);
      const createdAt = Date.parse(getNestedString(claim, ["metadata", "creationTimestamp"]) ?? "");
      const endsAt = Date.parse(getNestedString(claim, ["spec", "lifecycle", "shutdownTime"]) ?? "");
      const labels = (claim as { metadata?: { labels?: Record<string, string> } }).metadata?.labels ?? {};
      const idleTimeoutMs = Number(labels[IDLE_LABEL]);
      if (!claimName || !sandboxId || !createdAt || !(endsAt > Date.now()) || !(idleTimeoutMs > 0)) return [];
      if (ownedClaims.has(claimName) || getNestedString(claim, ["metadata", "deletionTimestamp"])) return [];
      if (owner !== undefined && labels[OWNER_LABEL] !== owner) return [];
      return [{
        claimName, labels, createdAt, claim,
        options: {
          sandboxId, claimName, namespace, idleTimeoutMs, createdAt, endsAt, kept: true,
          routerUrl: this.routerUrl,
          k8sClient: this.k8sClient,
          ...(this.signCall && { signCall: this.signCall }),
        },
      }];
    });
  }

  /**
   * The live sandboxes other processes made for `owner`, oldest first; each is given once. Each
   * stays as it was made: its claim, signed list and shutdownTime don't change.
   */
  async findSessions(owner: string): Promise<FoundSession[]> {
    const found = (await this.otherSandboxes(owner)).map(({ claimName, labels, createdAt, claim, options }): FoundSession => {
      ownedClaims.add(claimName);
      const gitScope = getNestedString(claim, ["metadata", "annotations", GIT_SCOPE_ANNOTATION]);
      return {
        session: new Session(options),
        template: getNestedString(claim, ["spec", "sandboxTemplateRef", "name"]) ?? "",
        ...(gitScope !== undefined && { gitScope }),
        labels,
        createdAt,
      };
    });
    return found.sort((a, b) => a.createdAt - b.createdAt);
  }

  /**
   * Delete the sandboxes with an owner that no process has used for their idle timeout, such as
   * those of a process that stopped. One whose last use can't be read now, or that can't be deleted
   * now, is left for the next time.
   */
  async removeIdleSessions(): Promise<string[]> {
    const removed: string[] = [];
    for (const { claimName, options } of await this.otherSandboxes()) {
      const session = new Session({ ...options, untimed: true });
      const leftMs = await session.idleLeftMs();
      // taken up by this process while that was asked: its own timer looks after it
      if (leftMs === undefined || leftMs > 0 || ownedClaims.has(claimName)) continue;
      try {
        // once: another process may take it up before the next time
        await deleteClaim({ k8sClient: this.k8sClient, namespace: session.namespace, name: claimName });
        removed.push(claimName);
      } catch (err) {
        logNotDeleted({ namespace: session.namespace, name: claimName }, err);
      }
    }
    return removed;
  }

  async exec(cmd: string, options: CreateSessionOptions = {}): Promise<ExecResult> {
    return this.withSession(options, (session) => session.commands.run(cmd, options.timeoutMs ?? ONE_SHOT_COMMAND_TIMEOUT_MS));
  }

  /** `use` a sandbox made for it, destroyed after. `timeoutMs` is what `use` needs once the sandbox is ready. */
  async withSession<T>(options: CreateSessionOptions, use: (session: Session) => Promise<T>): Promise<T> {
    const readyTimeoutMs = durationMs("readyTimeoutMs", options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
    const session = await this.createSession({
      ...options,
      timeoutMs: readyTimeoutMs + durationMs("timeoutMs", options.timeoutMs ?? ONE_SHOT_COMMAND_TIMEOUT_MS) + LIFETIME_SLACK_MS,
    });

    try {
      await session.waitUntilReady(readyTimeoutMs);
      return await use(session);
    } finally {
      // one that can't be deleted now is tried again later: `use` has its result
      await session.destroy().catch(() => undefined);
    }
  }

  /** Delete the claim of a sandbox that didn't start. */
  private async deleteClaimQuietly(name: string, namespace: string, kept: boolean): Promise<void> {
    // one that stays is left to removeIdleSessions
    await deleteForGood({ k8sClient: this.k8sClient, namespace, name }, { once: kept }).catch(() => ownedClaims.delete(name));
  }

  /** The object's state; undefined when it can't be read just now. */
  private async look(group: string, plural: string, name: string, namespace: string): Promise<unknown> {
    try {
      return await answered(`Reading ${name}`, (limit) => this.k8sClient.getNamespacedCustomObject({ group, version: VERSION, namespace, plural, name }, limit));
    } catch (err) {
      if (isRefusal(err)) throw err;
      return undefined;
    }
  }

  private async waitForSandboxAssignment(claimName: string, namespace: string, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const claim = await this.look(GROUP, SANDBOX_CLAIMS_PLURAL, claimName, namespace);
      const sandboxName = getNestedString(claim, ["status", "sandbox", "name"]);

      if (sandboxName) {
        return sandboxName;
      }

      await sleep(1_000);
    }

    throw new Error(`Timed out waiting for SandboxClaim ${claimName} to bind to a sandbox.`);
  }

  private async waitForSandboxRunning(sandboxName: string, namespace: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const sandbox = await this.look(SANDBOXES_GROUP, SANDBOXES_PLURAL, sandboxName, namespace);
      if (isSandboxReady(sandbox)) {
        return;
      }

      await sleep(1_000);
    }

    throw new Error(`Timed out waiting for sandbox ${sandboxName} to reach Running phase.`);
  }
}
