import { describe, expect, it } from "vitest";
import { connectorApprovalTarget } from "./connector-address.js";

describe("connectorApprovalTarget", () => {
  it("names the connector and its origin", () => {
    expect(connectorApprovalTarget("acme", "https://MCP.acme.example/{{workspace}}/sse")).toBe("acme https://mcp.acme.example");
    expect(connectorApprovalTarget("acme", "https://mcp.acme.example:8443")).toBe("acme https://mcp.acme.example:8443");
  });

  it("is null when the origin is not https or not fixed", () => {
    for (const url of ["", "http://mcp.acme.example", "{{url}}", "https://{{host}}/sse", "https://mcp.acme.example{{x}}/sse"]) {
      expect(connectorApprovalTarget("acme", url), url).toBeNull();
    }
  });
});
