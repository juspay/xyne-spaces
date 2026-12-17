import type { CustomObjectsApi } from "@kubernetes/client-node";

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

/** The claim a signed bundle is asked for: the claim just created, before it has the bundle. */
export interface GitScopeClaim {
  claimName: string;
  namespace: string;
  template: string;
  /** The claim's spec.lifecycle.shutdownTime. */
  endTime: Date;
  /** The claim's metadata.uid, from the create response: the gateway takes the bundle from this claim only, not from a new claim of the same name. */
  claimUid: string;
}

export interface CreateSessionOptions {
  template?: string;
  namespace?: string;
  timeoutMs?: number;
  readyTimeoutMs?: number;
  idleTimeoutMs?: number;
  /**
   * Returns this claim's signed bundle (the vault's, for the git gateway: its
   * repository list, bound to this claim's name and uid). Called once, after
   * the claim is created without it and before its sandbox is waited for; the
   * result is added to the claim as the `xyne.ai/sealed-credentials`
   * annotation by a JSON merge patch of that one annotation. If it throws, or
   * returns anything but non-empty base64 of at most 64 KiB, or the patch
   * fails, the claim is deleted and no sandbox is used. Omit for a claim
   * without git.
   */
  sealedBundle?: (claim: GitScopeClaim) => Promise<string>;
}

export interface KataClientOptions {
  routerUrl: string;
  namespace?: string;
  template?: string;
  /**
   * Minimum spacing between successive `createSession` calls on this client
   * instance, in milliseconds. Each SandboxClaim triggers a CoW clone off the
   * template's source VolumeSnapshot; GCP enforces a per-source-snapshot
   * `CreateVolume` rate limit and every retry counts. Spacing calls out ~10s
   * apart keeps well under that budget under bursty callers. Set 0 to
   * disable. Default: 10_000 (10s).
   */
  minCreateSpacingMs?: number;
  k8sClient?: CustomObjectsApi;
}

export interface SessionConstructorOptions {
  sandboxId: string;
  claimName: string;
  namespace: string;
  routerUrl: string;
  k8sClient: CustomObjectsApi;
  idleTimeoutMs?: number;
}

export interface SandboxRequestHeaders {
  "X-Sandbox-ID": string;
  "X-Sandbox-Namespace": string;
  "X-Sandbox-Port": string;
}
