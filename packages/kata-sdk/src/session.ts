import type { CustomObjectsApi } from "@kubernetes/client-node";
import { drain, errorMessage, jsonOf, limited, MAX_ANSWER_BYTES, SMALL_ANSWER_BYTES } from "./answers.js";
import { deleteClaim, deleteForGood, logNotDeleted, type Claim } from "./claims.js";
import { CommandsModule } from "./commands.js";
import { FilesystemModule } from "./filesystem.js";
import type { SandboxCallSigner, SessionConstructorOptions } from "./types.js";

const SANDBOX_PORT = 8888;
/** One call: the router checks the signature when the call starts, however long it then runs. */
const CALL_LIFETIME_SECONDS = 60;
/** For a call that sets no limit of its own: longer than the router waits for a sandbox. */
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
/** In a kept sandbox: touched while it is used, by whichever process uses it. */
const LAST_USED_FILE = "/tmp/.sandbox-last-used";
const LAST_USED_EVERY_MS = 60_000;
/** The longest a sandbox takes to start; its idle time counts from after that until it is first used. */
const STARTING_MS = 20 * 60_000;
/** When the last use couldn't be read, it is looked at again after this. */
const LOOK_AGAIN_MS = 5 * 60_000;
/** A longer timer fires at once. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** The sandbox was made from an image whose server doesn't have the route yet. */
export class NoRouteError extends Error {
  constructor() {
    super("Sandbox router request failed with status 404.");
  }
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

export class Session {
  readonly id: string;
  readonly claimName: string;
  readonly namespace: string;
  readonly commands: CommandsModule;
  readonly files: FilesystemModule;

  readonly routerUrl: string;
  private readonly k8sClient: CustomObjectsApi;
  private readonly signCall: SandboxCallSigner;
  private destroyed = false;
  private deleting: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleTimeoutMs: number;
  private readonly exitHandler: () => void;
  private readonly kept: boolean;
  private lastMarkedAt = 0;
  /** Calls whose answer isn't read to its end yet. */
  private openCalls = 0;
  /** Marks a kept sandbox as used while a call is open. */
  private marking: ReturnType<typeof setInterval> | null = null;
  private readonly createdAt: number;
  /** The claim's shutdownTime, in ms since epoch. */
  readonly endsAt: number;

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

    this.exitHandler = () => { this.destroy().catch(() => undefined); };
    this.kept = options.kept === true;
    this.createdAt = options.createdAt ?? Date.now();
    this.endsAt = options.endsAt ?? Infinity;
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

    if (!options.untimed) this.resetIdleTimer();
  }

  async waitUntilReady(timeoutMs = 120_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastError = "";

    while (Date.now() < deadline) {
      try {
        const response = await this.request("/", { method: "GET", signal: AbortSignal.timeout(10_000) }, SMALL_ANSWER_BYTES);
        await drain(response);
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }

      await sleep(1_000);
    }

    throw new Error(`Timed out waiting for sandbox ${this.id} to become ready.${lastError && ` Last error: ${lastError}`}`);
  }

  /**
   * Delete the sandbox. When that fails it throws, and the deletion is tried again in the background;
   * a kept one, which another process may take up, goes once nobody uses it. Calling this again
   * tries it at once.
   */
  async destroy(): Promise<void> {
    await deleteForGood(this.claim, { once: this.kept, remove: () => this.remove() });
  }

  private get claim(): Claim {
    return { k8sClient: this.k8sClient, namespace: this.namespace, name: this.claimName };
  }

  /** Delete the claim, unless it was. Until it is, the idle timer and the exit handler stay. */
  private remove(): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    // Idempotent delete: the claim may already be gone (idle/shutdown timer,
    // a concurrent destroy, or operator cleanup), which counts as deleted.
    this.deleting ??= deleteClaim(this.claim).then(() => {
      this.destroyed = true;
      this.clearIdleTimer();
      this.stopMarking();
      process.off("SIGTERM", this.exitHandler);
      process.off("SIGINT", this.exitHandler);
    }).finally(() => { this.deleting = null; });
    return this.deleting;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.destroy();
  }

  /** Headers for one call with `body` to this sandbox's `port` through the router, to `url` on the router. A call sent again needs new ones. */
  sandboxHeaders(method: string, url: string, body: RequestInit["body"], port = SANDBOX_PORT): Record<string, string> {
    // The signature covers it, so it has to be known now.
    if (body != null && typeof body !== "string") throw new Error("A call to a sandbox takes its body as text.");
    const { pathname, search } = new URL(url);
    return {
      "X-Sandbox-ID": this.id,
      "X-Sandbox-Namespace": this.namespace,
      "X-Sandbox-Port": String(port),
      ...this.signCall({ sandboxId: this.id, namespace: this.namespace, port, method: method.toUpperCase(), path: pathname, query: search.slice(1), body: body ?? "" }, CALL_LIFETIME_SECONDS),
    };
  }

  /** A call to the sandbox. Its answer can be read up to `maxBytes`; read it to the end, or cancel it. */
  async request(pathname: string, init: RequestInit, maxBytes = MAX_ANSWER_BYTES): Promise<Response> {
    const ended = this.callStarted();
    try {
      return await this.send(pathname, init, maxBytes, ended);
    } catch (err) {
      ended();
      throw err;
    }
  }

  /** The sandbox is in use until the function returned is called; its idle time counts from then. */
  callStarted(): () => void {
    this.openCalls += 1;
    this.resetIdleTimer();
    this.markUsed();
    if (this.kept && !this.marking) {
      this.marking = setInterval(() => this.mark(), this.markEveryMs);
      this.marking.unref();
    }
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.openCalls -= 1;
      if (this.openCalls > 0) return;
      this.stopMarking();
      this.markUsed();
      this.resetIdleTimer();
    };
  }

  private async send(pathname: string, init: RequestInit, maxBytes: number, ended?: () => void): Promise<Response> {
    const url = `${this.routerUrl}${pathname}`;
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(this.sandboxHeaders(init.method ?? "GET", url, init.body))) headers.set(name, value);

    const response = await fetch(url, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      // A call goes to its own sandbox and nowhere else.
      redirect: "error",
    });

    if (!response.ok) {
      // express's own page: the server in the sandbox has no such route
      if (response.status === 404 && response.headers.get("content-type")?.startsWith("text/html")) {
        await response.body?.cancel();
        throw new NoRouteError();
      }
      throw new Error(await errorMessage(response));
    }

    return limited(response, maxBytes, ended);
  }

  async requestJson<T>(pathname: string, init: RequestInit, maxBytes = MAX_ANSWER_BYTES): Promise<T> {
    const response = await this.request(pathname, init, maxBytes);
    return (await jsonOf(response)) as T;
  }

  private resetIdleTimer(delayMs = this.idleTimeoutMs): void {
    this.clearIdleTimer();
    if (this.destroyed) return;
    this.idleTimer = setTimeout(() => { void this.idleTimeoutPassed(); }, Math.min(delayMs, LONGEST_TIMER_MS));
    this.idleTimer.unref();
  }

  /** Not used by this process for the idle timeout. A kept sandbox goes only if no other process used it either. */
  private async idleTimeoutPassed(): Promise<void> {
    // used until its answer is read, but never past the sandbox's own end
    if (this.openCalls > 0 && Date.now() < this.endsAt) return this.resetIdleTimer(Math.min(this.idleTimeoutMs, this.endsAt - Date.now()));
    const firedTimer = this.idleTimer;
    if (this.kept && Date.now() < this.endsAt) {
      const leftMs = (await this.idleLeftMs()) ?? LOOK_AGAIN_MS;
      // used here while that was asked: its timer was set again
      if (this.idleTimer !== firedTimer) return;
      if (leftMs > 0) return this.resetIdleTimer(leftMs);
    }
    try {
      await this.remove();
    } catch (err) {
      logNotDeleted(this.claim, err);
      // it may be used again until the next try, which a call puts off
      if (this.idleTimer === firedTimer) this.resetIdleTimer(LOOK_AGAIN_MS);
    }
  }

  /** How long until a kept sandbox has been unused, by any process, for its idle timeout; undefined when that can't be read now. */
  async idleLeftMs(): Promise<number | undefined> {
    try {
      const response = await this.execute(`if [ -e ${LAST_USED_FILE} ]; then echo $(( $(date +%s) - $(stat -c %Y ${LAST_USED_FILE}) )); else echo unused; fi`);
      const { stdout } = (await jsonOf(response)) as { stdout?: unknown };
      const said = typeof stdout === "string" ? stdout.trim() : "";
      if (said === "unused") return this.createdAt + STARTING_MS + this.idleTimeoutMs - Date.now();
      return /^-?\d+$/.test(said) ? this.idleTimeoutMs - Math.max(0, Number(said)) * 1000 : undefined;
    } catch {
      return undefined;
    }
  }

  /** Note in a kept sandbox that it is in use, now and then. */
  private markUsed(): void {
    if (this.kept && Date.now() - this.lastMarkedAt >= this.markEveryMs) this.mark();
  }

  private get markEveryMs(): number {
    return Math.max(1000, Math.min(LAST_USED_EVERY_MS, this.idleTimeoutMs / 4));
  }

  private mark(): void {
    if (this.destroyed || Date.now() >= this.endsAt) return;
    this.lastMarkedAt = Date.now();
    void this.execute(`touch ${LAST_USED_FILE}`).then(drain).catch(() => { this.lastMarkedAt = 0; });
  }

  private stopMarking(): void {
    if (this.marking) clearInterval(this.marking);
    this.marking = null;
  }

  /** A command of the session's own, which doesn't count as use. */
  private execute(command: string): Promise<Response> {
    return this.send("/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
      signal: AbortSignal.timeout(10_000),
    }, SMALL_ANSWER_BYTES);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}
