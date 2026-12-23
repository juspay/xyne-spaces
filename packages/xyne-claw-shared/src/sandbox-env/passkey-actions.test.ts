import { describe, expect, it } from "vitest";
import {
  SANDBOX_ENV_APPROVE_ACTION,
  SANDBOX_ENV_DOWNLOAD_ACTION,
  SANDBOX_ENV_REJECT_ACTION,
  SANDBOX_ORG_TOKEN_COPY_ACTION,
  SANDBOX_ORG_TOKEN_REPLACE_ACTION,
  SANDBOX_ORG_TOKENS_LIST_ACTION,
  SANDBOX_ORG_TOKENS_PASSKEY_HEADER,
  SANDBOX_PROFILE_DISABLE_ACTION,
  SANDBOX_PROFILE_EDIT_ACTION,
  SANDBOX_PROFILE_ENABLE_ACTION,
  sandboxEnvApproveTarget,
  sandboxEnvDownloadTarget,
  sandboxEnvRejectTarget,
  sandboxOrgTokenCopyTarget,
  sandboxOrgTokenReplaceTarget,
  sandboxOrgTokensListTarget,
  sandboxProfileConfigHash,
  sandboxProfileEditTarget,
} from "./passkey-actions.js";
import { editedConfig, profileChanges } from "./profile-changes.js";
import { SANDBOX_ENV_APPROVE_TARGET_CASE, SANDBOX_PROFILE_EDIT_CASE } from "./passkey-actions.cases.js";

describe("sandbox environment passkey actions", () => {
  it("names each action as the data plane checks it", () => {
    expect([SANDBOX_ENV_APPROVE_ACTION, SANDBOX_ENV_DOWNLOAD_ACTION]).toEqual(["sandbox-env-approve", "sandbox-env-download"]);
  });

  it("approves the request's id and the digest of the whole canonical approval, whatever order the keys come in", async () => {
    const { approval, target } = SANDBOX_ENV_APPROVE_TARGET_CASE;
    expect(await sandboxEnvApproveTarget(approval)).toBe(target);
    const reversed = Object.fromEntries(Object.entries(approval).reverse()) as typeof approval;
    expect(await sandboxEnvApproveTarget(reversed)).toBe(target);
    // any other setting, config, file or requester is another target
    for (const other of [
      { ...approval, settings: { ...approval.settings, network: "package-sites" as const } },
      { ...approval, config: { ...approval.config, name: "other" } },
      { ...approval, files: { ...approval.files, "acme-web/proxy.yaml": "port: 3129\n" } },
      { ...approval, requestedBy: "user-test-only-2" },
    ]) {
      expect(await sandboxEnvApproveTarget(other)).not.toBe(target);
    }
  });

  it("leaves an empty orgTokens out, as the data plane does, and hashes a filled one", async () => {
    const { approval, target, orgTokens, targetWithOrgToken } = SANDBOX_ENV_APPROVE_TARGET_CASE;
    expect(await sandboxEnvApproveTarget({ ...approval, settings: { ...approval.settings, orgTokens: {} } })).toBe(target);
    expect(await sandboxEnvApproveTarget({ ...approval, settings: { ...approval.settings, orgTokens } })).toBe(targetWithOrgToken);
    // another token for the same org is another target
    expect(await sandboxEnvApproveTarget({ ...approval, settings: { ...approval.settings, orgTokens: { "github.com/acme": "0".repeat(64) } } })).not.toBe(targetWithOrgToken);
  });

  it("downloads by the request's id", () => {
    expect(sandboxEnvDownloadTarget("req-1")).toBe("req-1");
  });

  it("rejects by the request's id, and switches a profile off with its own action (plane/sandbox.rs REJECT, PROFILE_DISABLE)", () => {
    expect([SANDBOX_ENV_REJECT_ACTION, SANDBOX_PROFILE_ENABLE_ACTION, SANDBOX_PROFILE_DISABLE_ACTION]).toEqual(["sandbox-env-reject", "sandbox-profile-enable", "sandbox-profile-disable"]);
    expect(sandboxEnvRejectTarget("req-1")).toBe("req-1");
  });

  it("an org token's two actions have their own names and targets (plane/sandbox.rs ORG_TOKEN_REPLACE, ORG_TOKEN_COPY)", () => {
    expect([SANDBOX_ORG_TOKEN_REPLACE_ACTION, SANDBOX_ORG_TOKEN_COPY_ACTION]).toEqual(["sandbox-org-token-replace", "sandbox-org-token-copy"]);
    expect(sandboxOrgTokenReplaceTarget("req-1", "github.com/acme", "0".repeat(64))).toBe(`req-1:github.com/acme:${"0".repeat(64)}`);
    expect(sandboxOrgTokenCopyTarget("github.com/acme")).toBe("github.com/acme");
  });

  it("reading the org's token list has its own action, on the Claw org, in its own header (plane/sandbox.rs ORG_TOKENS_LIST)", () => {
    expect(SANDBOX_ORG_TOKENS_LIST_ACTION).toBe("sandbox-org-tokens-list");
    expect(sandboxOrgTokensListTarget("org-1")).toBe("org-1");
    expect(SANDBOX_ORG_TOKENS_PASSKEY_HEADER).toBe("x-claw-org-tokens-passkey");
  });

  it("a profile's change: its action, its base and its target are the data plane's (the contract's own example)", async () => {
    const { stored, baseHash, edit, digest, withMore, digestWithMore } = SANDBOX_PROFILE_EDIT_CASE;
    expect(SANDBOX_PROFILE_EDIT_ACTION).toBe("sandbox-profile-edit");
    expect(await sandboxProfileConfigHash(stored)).toBe(baseHash);
    expect(await sandboxProfileEditTarget("req-1", edit)).toBe(`req-1:${digest}`);
    expect(await sandboxProfileEditTarget("req-1", { ...edit, orgTokens: {} })).toBe(`req-1:${digest}`);
    expect(await sandboxProfileEditTarget("req-1", { ...edit, ...withMore })).toBe(`req-1:${digestWithMore}`);
  });

  it("an added repository is in the edit with its access, as the data plane takes it (profile_edit.rs, the same config)", async () => {
    const { stored, edit, addRepo, configWithRepo, digestWithRepo } = SANDBOX_PROFILE_EDIT_CASE;
    expect(editedConfig(stored, { name: edit.config.name, addRepos: [addRepo] })).toEqual(configWithRepo);
    expect(await sandboxProfileEditTarget("req-1", { ...edit, config: configWithRepo })).toBe(`req-1:${digestWithRepo}`);
    const readWrite = { ...configWithRepo, auxRepos: [{ ...configWithRepo.auxRepos[0]!, access: "rw" }] };
    expect(await sandboxProfileEditTarget("req-1", { ...edit, config: readWrite })).not.toBe(`req-1:${digestWithRepo}`);
  });
});

describe("what a profile's change changes", () => {
  it("names each field that differs with both values, and nothing that only has its keys in another order", () => {
    const before = { name: "Team web", steps: [{ type: "run", label: "a" }], sessionTimeoutMs: 1, same: { a: 1, b: 2 } };
    const after = { same: { b: 2, a: 1 }, steps: [{ label: "a", type: "run" }], name: "Team", idleTimeoutMs: 5 };
    expect(profileChanges(before, after)).toEqual([
      { field: "idleTimeoutMs", before: undefined, after: 5 },
      { field: "name", before: "Team web", after: "Team" },
      { field: "sessionTimeoutMs", before: 1, after: undefined },
    ]);
    expect(profileChanges(before, before)).toEqual([]);
  });
});
