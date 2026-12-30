/**
 * The route contract's check (acl/route-guards.ts, run in the image build by
 * scripts/check-route-guards.ts): every route claw-auth mounts has a guard(), the unguarded list
 * holds only unguarded routes, and the ESLint rule's exemptions are unmounted routers that still
 * need it.
 */
import express from "express";
import { describe, expect, it } from "vitest";
import { guard } from "./guard.js";
import { checkRouteGuards, stackOf, walk } from "./route-guards.js";

describe("every mounted route declares its access policy", () => {
  it("finds the mounted routes, every one guarded or listed, and only live exemptions", async () => {
    const { routes, problems } = await checkRouteGuards();
    expect(routes.map((r) => `${r.method} ${r.path}`)).toContain("POST /claw/api/v1/surfaces/slack/events");
    expect(problems).toEqual([]);
    const paths = routes.map((r) => r.path);
    for (const gone of ["/claw/api/v1/flow/action", "/claw/api/v1/internal/app-connectors/call", "/claw/api/v1/internal/workflow-sandbox/run"]) expect(paths).not.toContain(gone);
    expect(paths).toContain("/claw/api/v1/flow/app/:appId/action");
  }, 120_000);
});

describe("the walk", () => {
  it("follows mounted routers under their paths and tells guarded routes from the rest", () => {
    const app = express();
    const inner = express.Router();
    inner.get("/x/:id", guard({ who: ["user"] }), (_req, res) => res.end());
    inner.post("/y", (_req, res) => res.end());
    app.use("/api", (_req, _res, next) => next(), inner);
    app.put("/z", guard({ who: ["public"] }), (_req, res) => res.end());
    const { routes, routers } = walk(stackOf(app));
    expect(routes).toEqual([
      { method: "GET", path: "/api/x/:id", guarded: true },
      { method: "POST", path: "/api/y", guarded: false },
      { method: "PUT", path: "/z", guarded: true },
    ]);
    expect(routers.has(inner)).toBe(true);
  });
});
