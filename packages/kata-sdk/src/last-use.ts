import type { LastUse } from "./types.js";

const KEEP_MS = 25 * 60 * 60 * 1000;
const noted = new Map<string, number>();

/** For one process alone: another one, or this one started again, doesn't see what is noted. */
export const inThisProcess: LastUse = {
  async note(claimName, at) {
    for (const [name, time] of noted) if (at - time > KEEP_MS) noted.delete(name);
    noted.set(claimName, at);
  },
  async read(claimName) {
    return noted.get(claimName) ?? null;
  },
};
