import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(resolve(here, "./flow-action.ts"), "utf8");

// The resolver's own behaviour is tested in lib/run-actor.test.ts, including
// that it claims the jti exactly once. These pin the wiring: flow-action.ts has
// 40 imports and the repo's other test for it (flow-action-plan-guard.test.ts)
// reads the source for the same reason. They prove the shape, not the path.

describe("the signed-click route verifies once", () => {
  it("calls the resolver instead of verifying the token itself", () => {
    expect(src).toContain("const click = await actorFromFlowClick({");
  });

  it("no longer verifies or claims the token a second time", () => {
    // Both would reject the resolver's own claim as a replay.
    expect(src).not.toContain("verifySpacesEvent(");
    expect(src).not.toContain("claimEventJti(");
  });

  it("keeps the body-user check against the token's clicker", () => {
    expect(src).toContain("if (bodyUserId !== click.spacesUserId)");
  });

  it("takes the agent and workspace from the verified click, not the request", () => {
    expect(src).toContain('["agentSlug"] = click.agentSlug;');
    expect(src).toContain('res.locals["flowWorkspaceId"] = click.workspaceId;');
  });

  it("hands the sealed actor on through res.locals", () => {
    expect(src).toContain('res.locals["flowActor"] = click.actor;');
  });
});

describe("only the signed-click route carries a flow actor", () => {
  it("re-checks the actor rather than trusting res.locals", () => {
    expect(src).toContain('isVerifiedActor(res.locals["flowActor"])');
  });

  it("falls back to undefined, which the run layer reads as least privilege", () => {
    const decl = src.slice(src.indexOf("const flowActor"), src.indexOf("const flowActor") + 220);
    expect(decl).toContain(": undefined");
  });

  it("the other route sets no actor, so it stays least privilege", () => {
    // `/action` goes through verifySpacesSignature and never through the click
    // middleware, so nothing writes flowActor for it.
    expect(src).toContain('router.post("/action", pinAgentSlugFromHeader, verifySpacesSignature, handleFlowAction);');
    const assignments = src.match(/res\.locals\["flowActor"\]\s*=/g) ?? [];
    expect(assignments).toHaveLength(1);
  });

  it("every run site inside the handler offers the actor", () => {
    const handler = src.slice(src.indexOf("const handleFlowAction"));
    const runSites = handler.match(/runFor\(/g) ?? [];
    const helperCalls = handler.match(/await (dispatchContinuationRun|finishWriteSuccess)\(/g) ?? [];
    const wired = handler.match(/\.\.\.\(flowActor \? \{ actor: flowActor \} : \{\}\)/g) ?? [];
    // Four runs started here, plus four calls into the helpers that start the
    // fifth. Every one of them offers the actor.
    expect(runSites).toHaveLength(4);
    expect(helperCalls).toHaveLength(4);
    expect(wired).toHaveLength(runSites.length + helperCalls.length);
  });
});

describe("the continuation helper is reached only from the handler, and carries the actor", () => {
  it("takes the actor as a parameter rather than re-deriving one", () => {
    const fn = src.slice(src.indexOf("async function dispatchContinuationRun"), src.indexOf("async function finishWriteSuccess"));
    expect(fn).toContain("actor?: VerifiedActor | undefined;");
    // The helper uses the actor it was HANDED. Spelled via a local since the
    // boundary migration (a ternary needs the narrowing), so assert the
    // property it reads rather than one exact expression.
    expect(fn).toContain("const handedActor = opts.actor;");
    expect(fn).toContain("actor: handedActor");
    // and never a route-level one
    expect(fn).not.toContain("flowActor");
    // It must not resolve its own — there is no evidence to resolve from here.
    expect(fn).not.toContain("actorFromFlowClick");
  });

  it("the middle helper passes it through rather than dropping it", () => {
    const fn = src.slice(src.indexOf("async function finishWriteSuccess"), src.indexOf("const handleFlowAction"));
    expect(fn).toContain("actor?: VerifiedActor | undefined;");
    expect(fn).toContain("...(opts.actor ? { actor: opts.actor } : {})");
  });

  it("every caller of either helper is inside the handler and supplies the actor", () => {
    const handler = src.slice(src.indexOf("const handleFlowAction"));
    const callers = handler.match(/await (dispatchContinuationRun|finishWriteSuccess)\(/g) ?? [];
    const supplied = handler.match(/\.\.\.\(flowActor \? \{ actor: flowActor \} : \{\}\)/g) ?? [];
    expect(callers.length).toBe(4);
    // 4 helper callers + 4 runFor sites in the handler itself.
    expect(supplied.length).toBe(8);
  });

  it("no path reaches the continuation run without going through the handler", () => {
    const calls = src.match(/dispatchContinuationRun\(/g) ?? [];
    // one definition + three calls, all accounted for
    expect(calls.length).toBe(4);
  });

  it("all five run sites now offer an actor", () => {
    const sites = src.match(/runFor\(/g) ?? [];
    expect(sites.length).toBe(5);
  });
});

