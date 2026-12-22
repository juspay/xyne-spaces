/**
 * Pod-wide listeners (the Redis pub/sub subscribers in panel-signals, live-conversation-bus,
 * device-push, run-stream and agent-chat) must not run as whoever happened to create them. A
 * socket runs its callbacks in the async context it was created in, so a subscriber opened lazily
 * inside a request would answer every later message as that request's principal, grants and all.
 *
 *   inRootContext   run `fn` in the process's root context (no principal): create shared
 *                   connections here
 *   boundToCaller   a listener that runs in its registrant's context (that request's principal),
 *                   whatever context the emitter fires from
 *
 * The root context is captured when this module loads, at boot, before any request.
 */
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { currentPrincipal } from "../acl/principal.js";

const root = AsyncLocalStorage.snapshot();

export function inRootContext<T>(fn: () => T): T {
  return root(() => {
    // Loaded lazily inside a request, the snapshot would be that request's: refuse rather than
    // hand its principal to every later message.
    if (currentPrincipal()) throw new Error("root-context: loaded inside a request; import it at boot");
    return fn();
  });
}

export function boundToCaller<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return AsyncResource.bind(fn) as (...args: A) => R;
}
