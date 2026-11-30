// GIT_SCOPE_ANNOTATION: the annotation name that holds a claim's signed repo list
export { KataClient, GIT_SCOPE_ANNOTATION } from "./client.js";
export { Session } from "./session.js";
export { CommandsModule } from "./commands.js";
export { FilesystemModule } from "./filesystem.js";
// GitScopeClaim: what the gitScope option is told about the claim it signs a list for
export type { CreateSessionOptions, GitScopeClaim, ExecResult, FileEntry, JobStatus, KataClientOptions } from "./types.js";
