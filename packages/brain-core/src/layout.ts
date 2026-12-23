// The brain's layout in the Knowledge Base: one private collection per person (decided 2026-12-16).
//
//   Brain                 scopeType BRAIN          private, owner = the person, no shares, no agent grants
//   ├── sources/          scopeType BRAIN_SOURCES  sub-folders inherit their parent's scopeType
//   │   ├── calls/        <date> <call title>.md, written by the build run
//   │   ├── chats/        <date> chat-<code>.md, notes Ask AI saved from a chat with the person's approval
//   │   └── uploads/      what the person adds: .txt and .md, at most 1 MB
//   ├── wiki/             scopeType BRAIN_WIKI     written only by the build run
//   │   ├── thing/        <slug>.md
//   │   └── event/        <slug>.md
//   └── tasks/            scopeType BRAIN_TASKS    written only by the build run
//       └── <taskId>.md    one task with its history (tasks.ts)

export const BRAIN_SCOPE = "BRAIN";
export const BRAIN_SOURCES_SCOPE = "BRAIN_SOURCES";
export const BRAIN_WIKI_SCOPE = "BRAIN_WIKI";
export const BRAIN_TASKS_SCOPE = "BRAIN_TASKS";
export const BRAIN_SCOPES = new Set([BRAIN_SCOPE, BRAIN_SOURCES_SCOPE, BRAIN_WIKI_SCOPE, BRAIN_TASKS_SCOPE]);

export const BRAIN_COLLECTION_NAME = "Brain";

/** Folder paths under the Brain root, with the scope each is created with. */
export const BRAIN_FOLDERS: ReadonlyArray<{ path: string; scopeType: string }> = [
  { path: "sources", scopeType: BRAIN_SOURCES_SCOPE },
  { path: "sources/calls", scopeType: BRAIN_SOURCES_SCOPE },
  { path: "sources/chats", scopeType: BRAIN_SOURCES_SCOPE },
  { path: "sources/uploads", scopeType: BRAIN_SOURCES_SCOPE },
  { path: "wiki", scopeType: BRAIN_WIKI_SCOPE },
  { path: "wiki/thing", scopeType: BRAIN_WIKI_SCOPE },
  { path: "wiki/event", scopeType: BRAIN_WIKI_SCOPE },
  { path: "tasks", scopeType: BRAIN_TASKS_SCOPE },
];

/** Whether a collection's scopeType belongs to a brain. */
export function isBrainScope(scopeType: string | null | undefined): boolean {
  return !!scopeType && BRAIN_SCOPES.has(scopeType);
}
