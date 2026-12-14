/**
 * Environment for one tool call. A Spaces server run as its own process reads its connection
 * from process.env; the MCP service runs the same tools in-process under the data plane's call
 * record (spaces-tools/servers.ts), one call per async context, so each call's values come from
 * here and fall back to process.env.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<Readonly<Record<string, string>>>();

/** `name` for the current call: its own value when it has one, else process.env. */
export function callEnv(name: string): string | undefined {
  const own = store.getStore();
  return own && Object.prototype.hasOwnProperty.call(own, name) ? own[name] : process.env[name];
}

/** Run `fn` with `env` as the call's environment. */
export function withCallEnv<T>(env: Readonly<Record<string, string>>, fn: () => T): T {
  return store.run(env, fn);
}
