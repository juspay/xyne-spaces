import { describe, expect, it } from "vitest";
import { connectorApprovalTarget, connectorDefinition } from "./connector-address.js";

const url = "https://MCP.acme.example/{{workspace}}/sse";
const headers = { "x-team": 'a "b" \\ c', Authorization: "Bearer {{token}}" };

describe("connectorApprovalTarget", () => {
  it("names the connector, its origin and the hash of its URL and headers", async () => {
    // The same definition and hash as in the data plane's addresses.rs.
    const target = "acme https://mcp.acme.example 146b3363925b6f94ed402c2efd09e78863bd3eb875a01bbb87aee98b14c722b0";
    expect(await connectorApprovalTarget("acme", { url, headers })).toBe(target);
    expect(await connectorApprovalTarget("acme", { url, headers: { Authorization: headers.Authorization, "x-team": headers["x-team"] }, more: 1 })).toBe(target);
  });

  it("changes with the URL, a header's name and a header's template", async () => {
    const targets = await Promise.all(
      [
        { url, headers },
        { url: "https://MCP.acme.example/{{other}}/sse", headers },
        { url, headers: { ...headers, Authorization: "{{token}}" } },
        { url, headers: { "x-team": headers["x-team"], "X-Copy": headers.Authorization } },
        { url },
      ].map((template) => connectorApprovalTarget("acme", template)),
    );
    expect(targets).not.toContain(null);
    expect(new Set(targets).size).toBe(targets.length);
  });

  it("takes a scheme in any case", async () => {
    expect(await connectorApprovalTarget("acme", { url: "HTTPS://mcp.acme.example/{{x}}" })).toMatch(/^acme https:\/\/mcp\.acme\.example [0-9a-f]{64}$/);
  });

  it("is null when the origin is not https or not complete before the first field", async () => {
    for (const bad of ["", "http://mcp.acme.example", "{{url}}", "https://{{host}}/sse", "https://mcp.acme.example{{x}}/sse", "https://mcp.acme.example:44{{x}}/", "https://203.0.113.0{{x}}/", "https://0{{x}}/", "https://\\{{x}}/", "https:///mcp{{x}}/"]) {
      expect(await connectorApprovalTarget("acme", { url: bad }), bad).toBeNull();
    }
  });

  it("is null for anything but printable ASCII", async () => {
    for (const template of [{ url: "https://\t/mcp{{x}}" }, { url: "https://mcp.acme.example/\u202e" }, { url, headers: { x: "a\nb" } }]) {
      expect(await connectorApprovalTarget("acme", template), JSON.stringify(template)).toBeNull();
    }
  });
});

it("a definition holds the templates as text, headers by name", () => {
  expect(connectorDefinition({ url, headers: { b: 1, a: "x" } })).toEqual({ url, headers: [["a", "x"], ["b", "1"]] });
  for (const none of ["abc", null, undefined]) expect(connectorDefinition({ url, headers: none })).toEqual({ url, headers: [] });
  expect(connectorDefinition(null)).toEqual({ url: "", headers: [] });
});
