import { describe, expect, it, vi } from "vitest";
import { DEFAULT_REPO_CONFIGS } from "xyne-claw-shared";
import { gatewayOrgOfRepo } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { approvalWarnings, builtInOrgs, type InUse, type WarningSources } from "./approval-warnings.js";
import { testSettings } from "./test-fixtures.js";

const request = (settings = testSettings()) => ({ id: "req-1", workspaceId: "ws_1", requestedByUserId: "asker", settings });
const sources = (over: Partial<WarningSources> = {}): WarningSources => ({
  approvedInUse: async () => [],
  otherPending: async () => 0,
  workspacePlace: async () => ({ name: "Acme", member: true, role: "MEMBER" }),
  ...over,
});
const inUse = (over: Partial<InUse> = {}): InUse => ({ repos: [], image: null, requestedByUserId: "someone", ...over });

describe("what the approval screen points out", () => {
  it("compares each org and the image on its own", async () => {
    const settings = testSettings();
    const approved = [inUse({ repos: ["github.com/acme-org/other"] }), inUse({ image: settings.image })];
    expect((await approvalWarnings(sources({ approvedInUse: async () => approved }), request(settings))).isNew).toEqual({ orgs: ["git.example.net/acme"], image: false });
    expect((await approvalWarnings(sources(), request(settings))).isNew).toEqual({ orgs: ["git.example.net/acme", "github.com/acme-org"], image: true });
  });

  it("takes an org of a built-in profile for one in use", async () => {
    const orgs = [...builtInOrgs()];
    expect(orgs.length).toBeGreaterThan(0);
    expect(Object.keys(DEFAULT_REPO_CONFIGS).length).toBeGreaterThan(0);
    const org = orgs.find((entry) => entry.startsWith("github.com/"))!;
    const settings = testSettings({ repos: [{ url: `https://${org}/anything.git`, branch: "main" }] });
    expect(gatewayOrgOfRepo(`${org}/anything`)).toBe(org);
    expect((await approvalWarnings(sources(), request(settings))).isNew!.orgs).toEqual([]);
  });

  it("counts only the requester's own approved environments, and leaves this request out of the waiting ones", async () => {
    const otherPending = vi.fn(async () => 3);
    const result = await approvalWarnings(sources({ otherPending, approvedInUse: async () => [inUse({ requestedByUserId: "asker" }), inUse(), inUse({ requestedByUserId: "asker" })] }), request());
    expect(result.requester).toEqual({ place: { member: true, role: "MEMBER" }, otherPending: 3, approvedBefore: 2 });
    expect(otherPending).toHaveBeenCalledWith("asker", "req-1");
  });

  it("has no workspace and no settings for a git org's new token, only who asked", async () => {
    const workspacePlace = vi.fn(async () => null);
    const result = await approvalWarnings(sources({ workspacePlace }), { id: "req-1", workspaceId: null, requestedByUserId: "asker", settings: null });
    expect(result).toEqual({ isNew: null, requester: { place: null, otherPending: 0, approvedBefore: 0 }, workspace: null });
    expect(workspacePlace).not.toHaveBeenCalled();
  });
});
