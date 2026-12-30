import type { CustomObjectsApi } from "@kubernetes/client-node";
import type { Session } from "./session.js";

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface FileEntry {
  name: string;
  size: number;
  type: "file" | "directory";
  modTime: number;
}

export interface JobStatus {
  done: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/** The claim a git scope is requested for, fixed before the claim is created. */
export interface GitScopeClaim {
  claimName: string;
  namespace: string;
  template: string;
  /** The claim's spec.lifecycle.shutdownTime. */
  endTime: Date;
}

export interface CreateSessionOptions {
  template?: string;
  namespace?: string;
  /** How long the sandbox lives; at most 24 hours. */
  timeoutMs?: number;
  readyTimeoutMs?: number;
  /** How long it stays while nobody uses it; at most 24 hours. */
  idleTimeoutMs?: number;
  /**
   * Returns the signed git scope for this claim. Called once, after the claim
   * name and end time are fixed and before the claim is created; the result is
   * put on the claim as the `xyne.ai/git-scope` annotation. If it throws, no
   * claim is created and the error propagates. Omit for a claim without a list.
   */
  gitScope?: (claim: GitScopeClaim) => Promise<string>;
  /**
   * Who the sandbox is for, as a label value. With one, the sandbox outlives this process and
   * `KataClient.findSessions` finds it again under the same owner; its idle timeout and the
   * claim's shutdownTime still remove it. Without one it is deleted when the process is told to stop.
   */
  owner?: string;
  /** More labels for the claim of a sandbox with an `owner`, asked for after `gitScope`. */
  labels?: () => Record<string, string>;
  /** The sandboxes that share a limit: none is made while `max` of them are open. `id` is a label value. */
  group?: { id: string; max: number };
}

/** A sandbox another process may have made, found by its owner. */
export interface FoundSession {
  session: Session;
  template: string;
  /** The signed list on the claim, when it has one. */
  gitScope?: string;
  labels: Record<string, string>;
  createdAt: number;
}

/** What one call through the sandbox router may reach. */
export interface SandboxTarget {
  sandboxId: string;
  namespace: string;
  port: number;
  method: string;
  /** Without its query. */
  path: string;
  /** Without its "?"; "" for none. */
  query: string;
  /** What is sent; "" for no body. */
  body: string;
}

/** Returns the headers that let the router and the sandbox accept one call to `target`, within `lifetimeSeconds`. */
export type SandboxCallSigner = (target: SandboxTarget, lifetimeSeconds: number) => Record<string, string>;

/** When each sandbox that several processes may use was last used, kept outside the sandbox. */
export interface LastUse {
  /** `claimName` is in use at `at` (ms since epoch). */
  note(claimName: string, at: number): Promise<void>;
  /** The last time noted, null for none. It throws when that can't be read now. */
  read(claimName: string): Promise<number | null>;
}

export interface KataClientOptions {
  routerUrl: string;
  /** Signs each call to the router. The router refuses a call without it. */
  signCall: SandboxCallSigner;
  namespace?: string;
  template?: string;
  /**
   * Minimum spacing between successive `createSession` calls for one template
   * by all clients of this process, in milliseconds: they wait in order, and
   * one that would wait over 10 minutes fails. Each SandboxClaim triggers a CoW clone off the
   * template's source VolumeSnapshot; GCP enforces a per-source-snapshot
   * `CreateVolume` rate limit and every retry counts. Spacing calls out ~10s
   * apart keeps well under that budget under bursty callers. Set 0 to
   * disable. Default: 10_000 (10s).
   */
  minCreateSpacingMs?: number;
  k8sClient?: CustomObjectsApi;
  /** Shared by all processes that use the same sandboxes; when left out, this process's own. */
  lastUse?: LastUse;
}

export interface SessionConstructorOptions {
  sandboxId: string;
  claimName: string;
  namespace: string;
  routerUrl: string;
  k8sClient: CustomObjectsApi;
  signCall: SandboxCallSigner;
  idleTimeoutMs?: number;
  /** The sandbox has an owner: it stays when this process stops, and another one may use it too. */
  kept?: boolean;
  /** When the claim was made and when its shutdownTime is (ms since epoch); now and never when left out. */
  createdAt?: number;
  endsAt?: number;
  /** For a kept sandbox. */
  lastUse?: LastUse;
  /** Only looked at: no idle timer. */
  untimed?: boolean;
}
