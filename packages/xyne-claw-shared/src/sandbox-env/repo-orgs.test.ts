import { describe, expect, it } from "vitest";
import { orgTokenValueProblem, sandboxOrgTokenPath } from "./org-tokens.js";
import { gatewayOrgOfRepo, isGatewayOrg } from "./repo-orgs.js";

// the same cases as the vault's own test (claw-encryption org_tokens.rs, "orgs")
describe("a git org, as the gateway's org tokens name it", () => {
  it("takes a GitHub owner or a Bitbucket project on a canonical host", () => {
    for (const org of ["acme", "acme-corp", "a", "a1-b2", "a".repeat(39)]) expect([org, isGatewayOrg(`github.com/${org}`)]).toEqual([org, true]);
    for (const org of ["proj", "p", "jbiz", "p_1", "p".repeat(128)]) expect([org, isGatewayOrg(`bitbucket.example.net/${org}`)]).toEqual([org, true]);
  });

  it("refuses anything that is not one, a Bitbucket personal space included", () => {
    for (const org of ["", "-acme", "acme-", "ac--me", "ac.me", "ac_me", "ac/me", "Acme", "acme\n", "a".repeat(40)]) {
      expect([org, isGatewayOrg(`github.com/${org}`)]).toEqual([org, false]);
    }
    for (const org of ["", "~user", "1proj", "_p", "p-1", "p.1", "Proj", "proj\n", "p".repeat(129)]) {
      expect([org, isGatewayOrg(`bitbucket.example.net/${org}`)]).toEqual([org, false]);
    }
    for (const org of ["github.com", "Github.com/acme", "github.com:22/acme", "ssh.github.com/acme", "github.com/acme/web", "/acme", undefined, null, 7, ["github.com/acme"]]) {
      expect([org, isGatewayOrg(org)]).toEqual([org, false]);
    }
  });

  it("reads the org from a canonical repository address", () => {
    expect(gatewayOrgOfRepo("github.com/acme/web")).toBe("github.com/acme");
    expect(gatewayOrgOfRepo("bitbucket.example.net/jbiz/app/sub")).toBe("bitbucket.example.net/jbiz");
    expect(gatewayOrgOfRepo("bitbucket.example.net/~user/app")).toBeNull();
    expect(gatewayOrgOfRepo("github.com/acme")).toBeNull();
    expect(gatewayOrgOfRepo("")).toBeNull();
  });
});

// the same cases as the vault's own test (org_tokens.rs, "values"). Every value is TEST ONLY, made here.
describe("what a typed token must be", () => {
  const github = (length: number): string => `github_pat_${"A".repeat(length)}`;

  it("GitHub: a fine-grained token only", () => {
    for (const value of [github(22), github(82), github(255), `github_pat_${"aB3_".repeat(6)}`]) expect(orgTokenValueProblem("github.com/acme", value)).toBeNull();
    for (const value of ["", "github_pat_", github(21), github(256), `ghp_${"A".repeat(36)}`, `gho_${"A".repeat(36)}`, ` ${github(22)}`, `${github(22)}\n`, `${github(22)}-`]) {
      expect(orgTokenValueProblem("github.com/acme", value)).toContain("fine-grained GitHub token");
    }
  });

  it("Bitbucket: 16 to 512 of its characters", () => {
    for (const value of ["A".repeat(16), "A".repeat(512), "ab+/=_.-12345678"]) expect(orgTokenValueProblem("git.example.net/proj", value)).toBeNull();
    for (const value of ["", "A".repeat(15), "A".repeat(513), "A".repeat(16) + " ", "A".repeat(16) + "~"]) {
      expect(orgTokenValueProblem("git.example.net/proj", value)).toContain("Bitbucket access token");
    }
  });

  it("never repeats the value, and is sealed for one request and one org", () => {
    const value = "TEST-ONLY not a token";
    expect(orgTokenValueProblem("github.com/acme", value)).not.toContain(value);
    expect(sandboxOrgTokenPath("acme-web", "req-1", "github.com/acme")).toBe("sandbox-org-token/acme-web/req-1/github.com/acme");
    expect(sandboxOrgTokenPath(null, "req-1", "github.com/acme")).toBe("sandbox-org-token/-/req-1/github.com/acme");
  });
});
