// Why a build could not build an item or a batch, and what the person's card says for each. A fixed
// list: the reason is stored and shown readable, and the agent's own words could tell what a page is about.

export const BUILD_FAILURES = {
  empty: "there was nothing in it to build from",
  unreadable: "it could not be read",
  "pages-refused": "its pages could not be saved",
  "out-of-time": "the build ran out of time",
  other: "something went wrong while building it",
} as const;
export type BuildFailure = keyof typeof BUILD_FAILURES;
export const BUILD_FAILURE_REASONS = Object.keys(BUILD_FAILURES) as BuildFailure[];
