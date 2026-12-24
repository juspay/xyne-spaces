import type { CustomObjectsApi } from "@kubernetes/client-node";
import { CommandsModule } from "./commands.js";
import { FilesystemModule } from "./filesystem.js";
import type { SandboxCallSigner, SessionConstructorOptions } from "./types.js";

const SANDBOX_CLAIMS_GROUP = "extensions.agents.x-k8s.io";
const SANDBOX_CLAIMS_VERSION = "v1alpha1";
const SANDBOX_CLAIMS_PLURAL = "sandboxclaims";
const SANDBOX_PORT = 8888;
/** One call: the router checks the signature when the call starts, however long it then runs. */
const CALL_LIFETIME_SECONDS = 60;
export const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
/** In a kept sandbox: touched while it is used, by whichever process uses it. */
const LAST_USED_FILE = "/tmp/.sandbox-last-used";
const LAST_USED_EVERY_MS = 60_000;

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export class Session {
  readonly id: string;
  readonly claimName: string;
  readonly namespace: string;
  readonly commands: CommandsModule;
  readonly files: FilesystemModule;

  private readonly routerUrl: string;
  private readonly k8sClient: CustomObjectsApi;
  private readonly signCall: SandboxCallSigner | undefined;
  private destroyed = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleTimeoutMs: number;
  private readonly exitHandler: () => void;
  private readonly kept: boolean;
  private lastMarkedAt: number;

  constructor(options: SessionConstructorOptions) {
    this.id = options.sandboxId;
    this.claimName = options.claimName;
    this.namespace = options.namespace;
    this.routerUrl = options.routerUrl.replace(/\/$/, "");
    this.k8sClient = options.k8sClient;
    this.signCall = options.signCall;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.commands = new CommandsModule(this);
    this.files = new FilesystemModule(this);

    this.exitHandler = () => { void this.destroy(); };
    this.kept = options.kept === true;
    this.lastMarkedAt = options.found ? 0 : Date.now();
    // A kept sandbox stays when this process stops: the process that takes over finds it again
    // (KataClient.findSessions), and the claim's shutdownTime removes it if none does.
    if (!this.kept) {
      process.once("SIGTERM", this.exitHandler);
      process.once("SIGINT", this.exitHandler);
    }
    // Do NOT register uncaughtException/unhandledRejection handlers.
    // Node doesn't actually terminate on those by default, but registering
    // a one-shot here means *any unrelated rejection in the host process*
    // (e.g. a failing git fetch in worktree setup) triggers destroy() on
    // every live Session — which DELETEs the underlying SandboxClaim via
    // K8s API. That caused the ~5-min claim-churn cycle that matched the
    // worktree git-fetch retry deadline. Fail-loud is fine; cleanup
    // happens via SIGTERM (pod shutdown) and the SandboxClaim's own
    // shutdownTime / idle timer.

    this.resetIdleTimer();
  }

  async waitUntilReady(timeoutMs = 120_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastError = "";

    while (Date.now() < deadline) {
      try {
        const response = await this.request("/", { method: "GET" });
        if (response.ok) {
          return;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }

      await sleep(1_000);
    }

    throw new Error(`Timed out waiting for sandbox ${this.id} to become ready.${lastError && ` Last error: ${lastError}`}`);
  }

  async destroy(): Promise<void> {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.clearIdleTimer();
    process.off("SIGTERM", this.exitHandler);
    process.off("SIGINT", this.exitHandler);
    process.off("uncaughtException", this.exitHandler);
    process.off("unhandledRejection", this.exitHandler);

    // Idempotent delete: the claim may already be gone (idle/shutdown timer,
    // a concurrent destroy, or operator cleanup). A 404 here is success, not
    // an error — and this call often runs un-awaited from timers, so a thrown
    // 404 surfaces as an unhandledRejection in the host process.
    try {
      await this.k8sClient.deleteNamespacedCustomObject({
        group: SANDBOX_CLAIMS_GROUP,
        version: SANDBOX_CLAIMS_VERSION,
        namespace: this.namespace,
        plural: SANDBOX_CLAIMS_PLURAL,
        name: this.claimName,
      });
    } catch (err) {
      if ((err as { code?: number }).code !== 404) throw err;
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.destroy();
  }

  /** Headers for a call to this sandbox's `port` through the router, good for `lifetimeSeconds`. */
  sandboxHeaders(port = SANDBOX_PORT, lifetimeSeconds = CALL_LIFETIME_SECONDS): Record<string, string> {
    return {
      "X-Sandbox-ID": this.id,
      "X-Sandbox-Namespace": this.namespace,
      "X-Sandbox-Port": String(port),
      ...this.signCall?.({ sandboxId: this.id, namespace: this.namespace, port }, lifetimeSeconds),
    };
  }

  async request(pathname: string, init: RequestInit): Promise<Response> {
    this.resetIdleTimer();
    this.markUsed();
    return this.send(pathname, init);
  }

  private async send(pathname: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(this.sandboxHeaders())) headers.set(name, value);

    const response = await fetch(`${this.routerUrl}${pathname}`, {
      ...init,
      headers,
      // A call goes to its own sandbox and nowhere else.
      redirect: "error",
    });

    if (!response.ok) {
      const message = await this.readErrorMessage(response);
      throw new Error(message);
    }

    return response;
  }

  async requestJson<T>(pathname: string, init: RequestInit): Promise<T> {
    const response = await this.request(pathname, init);
    return (await response.json()) as T;
  }

  private resetIdleTimer(delayMs = this.idleTimeoutMs): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => { void this.idleTimeoutPassed(); }, delayMs);
    this.idleTimer.unref();
  }

  /** Not used by this process for the idle timeout. A kept sandbox goes only if no other process used it either. */
  private async idleTimeoutPassed(): Promise<void> {
    if (this.kept) {
      const firedTimer = this.idleTimer;
      const unusedMs = await this.unusedForMs().catch(() => Infinity);
      // used here while that was asked: its timer was set again
      if (this.idleTimer !== firedTimer) return;
      if (unusedMs < this.idleTimeoutMs) return this.resetIdleTimer(this.idleTimeoutMs - unusedMs);
    }
    await this.destroy();
  }

  private async unusedForMs(): Promise<number> {
    const response = await this.execute(`echo $(( $(date +%s) - $(stat -c %Y ${LAST_USED_FILE}) ))`);
    const seconds = Number.parseInt(String(((await response.json()) as { stdout?: unknown }).stdout), 10);
    return Number.isFinite(seconds) ? seconds * 1000 : Infinity;
  }

  /** Note in a kept sandbox that it is in use, now and then. */
  private markUsed(): void {
    if (!this.kept) return;
    const now = Date.now();
    if (now - this.lastMarkedAt < Math.min(LAST_USED_EVERY_MS, this.idleTimeoutMs / 4)) return;
    this.lastMarkedAt = now;
    void this.execute(`touch ${LAST_USED_FILE}`).catch(() => undefined);
  }

  /** A command of the session's own, which doesn't count as use. */
  private execute(command: string): Promise<Response> {
    return this.send("/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
      signal: AbortSignal.timeout(10_000),
    });
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private async readErrorMessage(response: Response): Promise<string> {
    const text = await response.text();

    try {
      const payload = JSON.parse(text) as unknown;
      if (isRecord(payload)) {
        const message = payload["message"];
        if (typeof message === "string" && message.length > 0) {
          return message;
        }
      }
    } catch {
    }

    if (text.length > 0) {
      return text;
    }

    return `Sandbox router request failed with status ${response.status}.`;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
