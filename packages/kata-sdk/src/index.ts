// SEALED_BUNDLE_ANNOTATION: the annotation name that holds a claim's signed bundle (its repo list, for the git gateway)
export { KataClient, SEALED_BUNDLE_ANNOTATION } from "./client.js";
export { Session } from "./session.js";
export { CommandsModule } from "./commands.js";
export { FilesystemModule } from "./filesystem.js";
export { runOnce } from "./run-once.js";
// GitScopeClaim: what the sealedBundle option is told about the claim its bundle is for
export type { CreateSessionOptions, GitScopeClaim, ExecResult, FileEntry, JobStatus, KataClientOptions } from "./types.js";
export type { RunOnceFile, RunOnceOptions, RunOnceOutputFile, RunOnceResult } from "./run-once.js";
