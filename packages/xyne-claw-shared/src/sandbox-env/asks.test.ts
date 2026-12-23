import { describe, expect, it } from "vitest";
import { SANDBOX_ASK_OP, environmentAskHash, profileEditAskHash, sandboxAskPath } from "./asks.js";
import { ApprovalShapeError, environmentApproval } from "./environment-approval.js";
import { SANDBOX_ENV_ASK_CASE, SANDBOX_PROFILE_EDIT_CASE } from "./passkey-actions.cases.js";

const { requestId, fields, hash } = SANDBOX_ENV_ASK_CASE;

describe("what the person who asks signs", () => {
  it("names the kind and the place the data plane checks (plane/sandbox.rs ask)", () => {
    expect([SANDBOX_ASK_OP, sandboxAskPath("acme-web", "req-1")]).toEqual(["sandbox-ask", "sandbox-ask/acme-web/req-1"]);
  });

  it("is the hash of a new environment's whole request, made from the form alone", async () => {
    expect(await environmentAskHash({ requestId, fields })).toBe(hash);
    expect(await environmentAskHash({ requestId, fields: Object.fromEntries(Object.entries(fields).reverse()) })).toBe(hash);
    const others: Array<{ requestId: string; fields: unknown }> = [
      { requestId: "req-test-only-2", fields },
      ...[
        { name: "acme-api" },
        { displayName: "Acme" },
        { workspaceId: "ws-other" },
        { repos: [fields.repos[0]!] },
        // one repository's access: the passkey of the admin who approves covers it
        { repos: [fields.repos[0]!, { ...fields.repos[1]!, access: "rw" as const }] },
        { steps: [{ ...fields.steps[0]!, cmd: "curl x" }] },
        { idleTimeoutMs: 1 },
        // only in the record, not in the profile's own members
        { extraBuildCommands: "curl x" },
        { image: "other" },
        { env: [] },
        { network: "package-sites" },
        { orgTokens: { "github.com/acme": "0".repeat(64) } },
      ].map((over) => ({ requestId, fields: { ...fields, ...over } })),
    ];
    const seen = new Set([hash]);
    for (const other of others) seen.add(await environmentAskHash(other));
    expect(seen.size).toBe(others.length + 1);
    await expect(environmentAskHash({ requestId, fields: { ...fields, credentials: [] } })).rejects.toThrow(ApprovalShapeError);
  });

  it("is in the approval word for word: only the files come on top", () => {
    const files = [{ path: "a.yaml", content: "x\n", sha256: "ab".repeat(32) }];
    const { settings, config } = environmentApproval({ requestId, fields, files, requestedBy: "asker" });
    expect(settings.requestId).toBe(requestId);
    expect(config["approvedRequest"]).toEqual({ fields, files: [{ path: "a.yaml", sha256: "ab".repeat(32), bytes: 2 }] });
  });

  it("is the hash of a profile's change, without who asks", async () => {
    const { edit, withMore, askHash, askHashWithMore, configWithRepo, askHashWithRepo } = SANDBOX_PROFILE_EDIT_CASE;
    expect(await profileEditAskHash(edit)).toBe(askHash);
    expect(await profileEditAskHash({ ...edit, config: configWithRepo })).toBe(askHashWithRepo);
    expect(await profileEditAskHash({ ...edit, orgTokens: {} })).toBe(askHash);
    expect(await profileEditAskHash({ ...edit, ...withMore })).toBe(askHashWithMore);
    for (const over of [{ key: "x" }, { baseHash: "0".repeat(64) }, { config: { ...edit.config, name: "x" } }]) expect(await profileEditAskHash({ ...edit, ...over })).not.toBe(askHash);
  });
});
