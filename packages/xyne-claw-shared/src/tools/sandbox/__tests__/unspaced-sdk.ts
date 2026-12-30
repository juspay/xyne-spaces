import type * as Sdk from "@xyne/kata-sdk";

/** kata-sdk whose clients make their sandboxes one right after the other: a test makes many of one template. */
export function unspacedSdk(sdk: typeof Sdk): typeof Sdk {
  return {
    ...sdk,
    KataClient: class extends sdk.KataClient {
      constructor(options: Sdk.KataClientOptions) {
        super({ ...options, minCreateSpacingMs: 0 });
      }
    },
  };
}
