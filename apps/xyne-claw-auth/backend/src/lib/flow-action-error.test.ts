import { describe, expect, it } from "vitest";
import { SpacesApiError } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { classifyToolError, extractErrorStatus, extractUpstreamMessage, flowActionError } from "./flow-action-error.js";

describe("classifyToolError (XYNE-66467)", () => {
  it("says a 401 is about the sign-in, not about edit access", () => {
    const out = classifyToolError(new Error('Automation create error: Spaces API 401: {"error":"Unauthorized"}'), { tool: "spaces-automation-create" });
    expect(out).toMatchObject({ code: "PERMISSION_DENIED", message: expect.stringContaining("didn't accept the sign-in") });
  });

  it("maps the 13 Oct canvas incident (read-only user, Spaces 403) to PERMISSION_DENIED with readable copy", () => {
    // What callTool throws: plain Error from the MCP text + httpStatus lifted from _meta.
    const err = Object.assign(new Error('Edit canvas error: Spaces API 403: {"error":"Permission denied"}'), {
      httpStatus: 403,
    });
    const out = classifyToolError(err, { tool: "spaces-edit-canvas" });
    expect(out).toEqual({
      type: "error",
      code: "PERMISSION_DENIED",
      retryable: false,
      message: "You don't have edit access to this canvas. Ask its owner to give you edit access, then try again.",
    });
    expect(out.message).not.toMatch(/422|\{|Spaces API/);
  });

  it("falls back to the `Spaces API <status>` prefix when no structured status survived", () => {
    const out = classifyToolError(new Error('Edit canvas error: Spaces API 403: {...}'), { tool: "spaces-edit-canvas" });
    expect(out.code).toBe("PERMISSION_DENIED");
  });

  it.each([
    [401, "PERMISSION_DENIED", false],
    [403, "PERMISSION_DENIED", false],
    [404, "NOT_FOUND", false],
    [409, "CONFLICT", false],
    [400, "INVALID_INPUT", false],
    [422, "INVALID_INPUT", false],
    [429, "RATE_LIMITED", true],
    [500, "UPSTREAM_UNAVAILABLE", false],
    [503, "UPSTREAM_UNAVAILABLE", false],
    [418, "INTERNAL", false],
  ] as const)("SpacesApiError %i → %s (retryable=%s)", (status, code, retryable) => {
    const out = classifyToolError(new SpacesApiError(status, `Spaces API ${status}: nope`), { tool: "spaces-create-ticket" });
    expect(out.code).toBe(code);
    expect(out.retryable).toBe(retryable);
  });

  it("asks to check first when the service failed or didn't answer", () => {
    expect(classifyToolError(new SpacesApiError(0, "Spaces API network error: "), { tool: "x" }).code).toBe(
      "UPSTREAM_UNAVAILABLE",
    );
    for (const text of [
      "fetch failed",
      "timed out",
      "Issue created but webhook failed: connect ECONNREFUSED 10.0.0.5:443",
      "Spaces 502: data plane 503",
      "https://api.example.com/issues: 502 Bad Gateway []",
      "Request failed with status code 503",
    ]) {
      expect(classifyToolError(new Error(text), { tool: "x" }), text).toMatchObject({ code: "UPSTREAM_UNAVAILABLE", retryable: false, message: expect.stringContaining("Check before you try again") });
    }
  });

  it("tells the person a Spaces write runs only as its approver, from the runner or the data plane", () => {
    const message = "This Spaces action runs only as the person who approves it. Approve it from its card in the Spaces thread.";
    for (const err of [Object.assign(new Error(message), { reason: "spaces-user-token-required" }), { status: 403, reason: "spaces-user-token-required" }]) {
      expect(classifyToolError(err, { tool: "spaces-create-ticket" })).toMatchObject({ code: "PERMISSION_DENIED", message });
    }
  });

  it("says an org admin can allow a connection the agent isn't granted", () => {
    const err = Object.assign(new Error("credential-not-granted"), { status: 403, reason: "credential-not-granted" });
    expect(classifyToolError(err, { tool: "jira-create-issue" })).toMatchObject({ code: "PERMISSION_DENIED", message: expect.stringContaining("Access requests") });
  });

  it("keeps the old conversation-not-found guidance", () => {
    const out = classifyToolError(new Error("conversation not found"), { tool: "spaces-send-message" });
    expect(out.code).toBe("NOT_FOUND");
    expect(out.message).toMatch(/Re-run the agent/);
  });

  it("maps revoked OAuth to CONNECTION_REQUIRED", () => {
    expect(classifyToolError(new Error("invalid_grant: token has been revoked"), { tool: "gmail-send" }).code).toBe(
      "CONNECTION_REQUIRED",
    );
  });

  it("passes a readable validation message through for INVALID_INPUT, but never raw JSON", () => {
    const readable = classifyToolError(
      new SpacesApiError(400, 'Spaces API 400: {"error":"title is required"}'),
      { tool: "spaces-create-ticket" },
    );
    expect(readable.message).toBe("The change was rejected: title is required");

    const unreadable = classifyToolError(new SpacesApiError(422, "Spaces API 422: <html>bad</html>"), { tool: "x" });
    expect(unreadable.message).not.toMatch(/html/);
  });

  it("unknown errors become INTERNAL with generic copy, not the raw text", () => {
    const out = classifyToolError(new Error("TypeError: cannot read properties of undefined"), { tool: "x" });
    expect(out.code).toBe("INTERNAL");
    expect(out.message).not.toMatch(/TypeError/);
  });
});

describe("helpers", () => {
  it("extractErrorStatus reads status, httpStatus and message prefixes", () => {
    expect(extractErrorStatus(new SpacesApiError(404, "x"))).toBe(404);
    expect(extractErrorStatus(Object.assign(new Error("x"), { httpStatus: 403 }))).toBe(403);
    expect(extractErrorStatus(new Error("Spaces app API 409: dup"))).toBe(409);
    expect(extractErrorStatus(new Error("nothing"))).toBeUndefined();
  });

  it("extractUpstreamMessage pulls error/message out of a JSON body", () => {
    expect(extractUpstreamMessage(new Error('Spaces API 403: {"error":"Permission denied"}'))).toBe("Permission denied");
    expect(extractUpstreamMessage(new Error("Spaces API 403: {...}"))).toBeUndefined();
  });

  it("flowActionError sets retryable from the code", () => {
    expect(flowActionError("MISCONFIGURED")).toMatchObject({ code: "MISCONFIGURED", retryable: false });
    expect(flowActionError("RATE_LIMITED").retryable).toBe(true);
  });
  it("treats credentials the provider rejected as a connection to reconnect", () => {
    const out = classifyToolError(new Error("failed to create issue: POST https://api.github.com/repos/o/r/issues: 401 Bad credentials []"), { tool: "issue_write" });
    expect(out.code).toBe("CONNECTION_REQUIRED");
  });
});
