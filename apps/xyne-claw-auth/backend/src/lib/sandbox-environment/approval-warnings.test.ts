import { describe, expect, it, vi } from "vitest";
import { approvalWarnings, type InUse, type WarningSources } from "./approval-warnings.js";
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

  it("a git org of a built-in profile is new to a Claw org that has no token for it, and one it has a token for is not", async () => {
    const settings = testSettings({ repos: [{ url: "https://github.com/juspay/anything.git", branch: "main", access: "r" }] });
    expect((await approvalWarnings(sources(), request(settings))).isNew!.orgs).toEqual(["github.com/juspay"]);
    expect((await approvalWarnings(sources(), { ...request(settings), withToken: ["github.com/juspay"] })).isNew!.orgs).toEqual([]);
    // a change that adds a repository of it, alike
    const change = { ...request(), settings: null, change: { orgs: ["github.com/juspay"] } };
    expect((await approvalWarnings(sources(), change)).isNew).toEqual({ orgs: ["github.com/juspay"], image: false });
    expect((await approvalWarnings(sources(), { ...change, withToken: ["github.com/juspay"] })).isNew).toEqual({ orgs: [], image: false });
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
