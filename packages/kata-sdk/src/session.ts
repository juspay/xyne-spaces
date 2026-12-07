import type { CustomObjectsApi } from "@kubernetes/client-node";
import { CommandsModule } from "./commands.js";
import { FilesystemModule } from "./filesystem.js";
import type { SandboxRequestHeaders, SessionConstructorOptions } from "./types.js";

const SANDBOX_CLAIMS_GROUP = "extensions.agents.x-k8s.io";
const SANDBOX_CLAIMS_VERSION = "v1alpha1";
const SANDBOX_CLAIMS_PLURAL = "sandboxclaims";
const SANDBOX_PORT = 8888;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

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
  private destroyed = false;
  private destroyPromise: Promise<void> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleTimeoutMs: number;
  private static readonly sessions = new Set<Session>();
  private static draining = false;

  static beginDrain(): void {
    Session.draining = true;
    for (const session of Session.sessions) session.clearIdleTimer();
  }

  static async shutdownAll(): Promise<void> {
    await Promise.all([...Session.sessions].map(session => session.destroy()));
  }

  constructor(options: SessionConstructorOptions) {
    this.id = options.sandboxId;
    this.claimName = options.claimName;
    this.namespace = options.namespace;
    this.routerUrl = options.routerUrl.replace(/\/$/, "");
    this.k8sClient = options.k8sClient;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.commands = new CommandsModule(this);
    this.files = new FilesystemModule(this);

    Session.sessions.add(this);

    this.resetIdleTimer();
  }

  async waitUntilReady(timeoutMs = 120_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      try {
        const response = await this.request("/", { method: "GET" });
        if (response.ok) {
          return;
        }
      } catch {
      }

      await sleep(1_000);
    }

    throw new Error(`Timed out waiting for sandbox ${this.id} to become ready.`);
  }

  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise;
    this.destroyed = true;
    this.clearIdleTimer();
    const close = async (): Promise<void> => {
      try {
        await this.k8sClient.deleteNamespacedCustomObject({
          group: SANDBOX_CLAIMS_GROUP,
          version: SANDBOX_CLAIMS_VERSION,
          namespace: this.namespace,
          plural: SANDBOX_CLAIMS_PLURAL,
          name: this.claimName,
        });
      } catch (error) {
        if ((error as { code?: number }).code !== 404) throw error;
      }
      Session.sessions.delete(this);
    };
    this.destroyPromise = close().catch(error => {
      // Retain failed claims for an explicit retry and report incomplete drain.
      this.destroyed = false;
      this.destroyPromise = undefined;
      throw error;
    });
    return this.destroyPromise;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.destroy();
  }

  sandboxHeaders(): SandboxRequestHeaders {
    return {
      "X-Sandbox-ID": this.id,
      "X-Sandbox-Namespace": this.namespace,
      "X-Sandbox-Port": String(SANDBOX_PORT),
    };
  }

  async request(pathname: string, init: RequestInit): Promise<Response> {
    this.resetIdleTimer();

    const headers = new Headers(init.headers);
    const sandboxHeaders = this.sandboxHeaders();
    headers.set("X-Sandbox-ID", sandboxHeaders["X-Sandbox-ID"]);
    headers.set("X-Sandbox-Namespace", sandboxHeaders["X-Sandbox-Namespace"]);
    headers.set("X-Sandbox-Port", sandboxHeaders["X-Sandbox-Port"]);

    const response = await fetch(`${this.routerUrl}${pathname}`, {
      ...init,
      headers,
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

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    if (Session.draining) return;
    this.idleTimer = setTimeout(() => { void this.destroy().catch(error => console.error('[kata-session] idle claim cleanup failed', error)); }, this.idleTimeoutMs);
    this.idleTimer.unref();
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
