import { describe, expect, it } from "vitest";
import * as v from "./provider-credential-scope.js";

describe("credential scopes and handles", () => {
  it("name the row the vault reads, and hash to the data plane's handle", () => {
    expect(v.userCredentialScope("org-a", "user-1", "claude")).toEqual({ org: "org-a", user: "user-1", path: "creds/user/claude" });
    expect(v.agentCredentialScope("org-a", "agent-2", "codex")).toEqual({ org: "org-a", user: "agent", agent: "agent-2", path: "creds/agent/codex" });
    expect(v.sharedCredentialScope({ id: "sh1", orgId: "org-a", ownerUserId: "user-1" })).toEqual({ org: "org-a", user: "user-1", path: "creds/shared/sh1" });
    // Same values as the data plane's auth.rs test (credential_handle).
    expect(v.credentialHandle(v.userCredentialScope("org-a", "user-1", "claude"))).toBe("cred-df100c9ca58a8910");
    expect(v.credentialHandle(v.agentCredentialScope("org-a", "agent-2", "codex"))).toBe("cred-31c9b447dceac81b");
    expect(v.credentialClaim(v.agentCredentialScope("org-a", "agent-2", "codex"))).toEqual({ org: "org-a", sub: "agent", agt: "agent-2", path: "creds/agent/codex" });
  });
});
