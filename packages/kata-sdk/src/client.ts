import { randomBytes } from "node:crypto";
import { CustomObjectsApi, KubeConfig, PatchStrategy, setHeaderOptions } from "@kubernetes/client-node";
import { Session } from "./session.js";
import type { CreateSessionOptions, ExecResult, GitScopeClaim, KataClientOptions } from "./types.js";

const GROUP = "extensions.agents.x-k8s.io";
const SANDBOXES_GROUP = "agents.x-k8s.io";
const VERSION = "v1alpha1";
const SANDBOX_CLAIMS_PLURAL = "sandboxclaims";
const SANDBOXES_PLURAL = "sandboxes";
const DEFAULT_NAMESPACE = "xyne-apps";
const DEFAULT_TEMPLATE = "kata-workspace-template";
const DEFAULT_SESSION_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_READY_TIMEOUT_MS = 120 * 1000;
const ONE_SHOT_SESSION_TIMEOUT_MS = 60 * 1000;
// Minimum spacing between SandboxClaim creations on one client instance.
// SandboxClaims CoW-clone off the template's source VolumeSnapshot; GCP
// throttles per-source-snapshot CreateVolume ops, so bursts trip a
// self-sustaining retry loop. 10s spacing keeps callers under the budget.
const DEFAULT_MIN_CREATE_SPACING_MS = 10_000;
/**
 * Claim annotation that carries the claim's signed bundle: the list of repositories the sandbox may use through the
 * git gateway, signed by the vault for this one claim (its name and uid). The only list the gateway reads; a claim
 * without it gets no git. It is signed, not encrypted ("sealed" in the names is from before): nothing here reads it,
 * and a changed or copied one fails at the gateway. It is added after the claim is created, by a merge patch of this
 * one annotation, before the sandbox is waited for.
 */
export const SEALED_BUNDLE_ANNOTATION = "xyne.ai/sealed-credentials";
/** The gateway's limit on the annotation: the base64 of a bundle the vault keeps under 32 KiB. */
const SEALED_BUNDLE_MAX_LENGTH = 64 * 1024;
const SEALED_BUNDLE_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** A Kubernetes object uid as the API server makes it: lowercase 8-4-4-4-12 hex (the form the vault takes). */
const KUBERNETES_UID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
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
  private readonly minCreateSpacingMs: number;
  // Wall-clock time (ms since epoch) at which the NEXT createSession call
  // is allowed to actually issue its CreateNamespacedCustomObject. Each
  // caller advances the marker atomically so concurrent bursts serialize
  // into a 10s-spaced queue instead of all racing to hit GCP at once.
  private nextCreateAllowedTime = Date.now();

  constructor(options: KataClientOptions) {
    this.routerUrl = options.routerUrl.replace(/\/$/, "");
    this.namespace = options.namespace ?? DEFAULT_NAMESPACE;
    this.template = options.template ?? DEFAULT_TEMPLATE;
    this.minCreateSpacingMs =
      options.minCreateSpacingMs ?? DEFAULT_MIN_CREATE_SPACING_MS;
    this.k8sClient = options.k8sClient ?? createKubeClient();
  }

  private async claimCreateSlot(): Promise<void> {
    if (this.minCreateSpacingMs <= 0) return;
    const now = Date.now();
    const startAt = Math.max(now, this.nextCreateAllowedTime);
    // Reserve the slot BEFORE awaiting; concurrent callers get sequential
    // slots even if they enter this method at the same tick.
    this.nextCreateAllowedTime = startAt + this.minCreateSpacingMs;
    const waitMs = startAt - now;
    if (waitMs > 0) await sleep(waitMs);
  }

  async createSession(options: CreateSessionOptions = {}): Promise<Session> {
    const namespace = options.namespace ?? this.namespace;
    const template = options.template ?? this.template;
    const timeoutMs = options.timeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS;
    const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    const claimName = `kata-claim-${randomHex(8)}`;

    await this.claimCreateSlot();

    const endTime = new Date(Date.now() + timeoutMs);
    const shutdownTime = endTime.toISOString();

    // The claim is created the same way with or without git: no annotation, and never
    // spec.additionalPodMetadata or spec.env. A bundle is added after, once the claim's uid is known.
    const created: unknown = await this.k8sClient.createNamespacedCustomObject({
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
    });

    let sandboxName: string;
    try {
      // the bundle before anything is waited for: any failure here deletes the claim below
      if (options.sealedBundle) {
        await this.addSealedBundle(options.sealedBundle, created, { claimName, namespace, template, endTime });
      }
      sandboxName = await this.waitForSandboxAssignment(claimName, namespace, readyTimeoutMs);
      await this.waitForSandboxRunning(sandboxName, namespace, readyTimeoutMs);
    } catch (err) {
      await this.deleteClaimQuietly(claimName, namespace);
      throw err;
    }

    return new Session({
      sandboxId: sandboxName,
      claimName,
      namespace,
      routerUrl: this.routerUrl,
      k8sClient: this.k8sClient,
      ...(options.idleTimeoutMs !== undefined && { idleTimeoutMs: options.idleTimeoutMs }),
    });
  }

  async exec(cmd: string, options: CreateSessionOptions = {}): Promise<ExecResult> {
    const session = await this.createSession({
      ...options,
      timeoutMs: ONE_SHOT_SESSION_TIMEOUT_MS,
    });

    try {
      await session.waitUntilReady(options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
      return await session.commands.run(cmd, options.timeoutMs ?? ONE_SHOT_SESSION_TIMEOUT_MS);
    } finally {
      await session.destroy();
    }
  }

  /**
   * Puts the signed bundle on a claim just created: it is asked for the uid the create returned, checked, and added
   * by a JSON merge patch of that one annotation (the runtime may change nothing else on a claim). The patch's answer
   * must be the same claim carrying exactly that bundle. Throws on any failure; the caller deletes the claim.
   */
  private async addSealedBundle(
    sealedBundle: NonNullable<CreateSessionOptions["sealedBundle"]>,
    created: unknown,
    claim: Omit<GitScopeClaim, "claimUid">,
  ): Promise<void> {
    const { claimName, namespace } = claim;
    const claimUid = getNestedString(created, ["metadata", "uid"]);
    if (getNestedString(created, ["metadata", "name"]) !== claimName || !claimUid || !KUBERNETES_UID_RE.test(claimUid)) {
      throw new Error(`SandboxClaim ${claimName} was created without a usable metadata.uid; it is deleted and no sandbox is used.`);
    }
    const sealed = await sealedBundle({ ...claim, claimUid });
    // an empty or odd answer is a failure too: never a claim without its bundle
    if (typeof sealed !== "string" || sealed.length === 0 || sealed.length > SEALED_BUNDLE_MAX_LENGTH || !SEALED_BUNDLE_RE.test(sealed)) {
      throw new Error(`No usable sealed bundle was returned for SandboxClaim ${claimName}; it is deleted and no sandbox is used.`);
    }
    const patched: unknown = await this.k8sClient.patchNamespacedCustomObject(
      {
        group: GROUP,
        version: VERSION,
        namespace,
        plural: SANDBOX_CLAIMS_PLURAL,
        name: claimName,
        body: { metadata: { annotations: { [SEALED_BUNDLE_ANNOTATION]: sealed } } },
      },
      setHeaderOptions("Content-Type", PatchStrategy.MergePatch),
    );
    if (getNestedString(patched, ["metadata", "uid"]) !== claimUid || getNestedString(patched, ["metadata", "annotations", SEALED_BUNDLE_ANNOTATION]) !== sealed) {
      throw new Error(`SandboxClaim ${claimName} does not carry its sealed bundle after the patch; it is deleted and no sandbox is used.`);
    }
  }

  private async deleteClaimQuietly(claimName: string, namespace: string): Promise<void> {
    try {
      await this.k8sClient.deleteNamespacedCustomObject({
        group: GROUP,
        version: VERSION,
        namespace,
        plural: SANDBOX_CLAIMS_PLURAL,
        name: claimName,
      });
    } catch (err) {
      if ((err as { code?: number }).code === 404) return;
      console.error(`Failed to delete orphaned SandboxClaim ${claimName} in ${namespace} after provisioning error:`, err);
    }
  }

  private async waitForSandboxAssignment(claimName: string, namespace: string, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const claim = await this.k8sClient.getNamespacedCustomObject({
        group: GROUP,
        version: VERSION,
        namespace,
        plural: SANDBOX_CLAIMS_PLURAL,
        name: claimName,
      });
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
      const sandbox = await this.k8sClient.getNamespacedCustomObject({
        group: SANDBOXES_GROUP,
        version: VERSION,
        namespace,
        plural: SANDBOXES_PLURAL,
        name: sandboxName,
      });
      if (isSandboxReady(sandbox)) {
        return;
      }

      await sleep(1_000);
    }

    throw new Error(`Timed out waiting for sandbox ${sandboxName} to reach Running phase.`);
  }
}
