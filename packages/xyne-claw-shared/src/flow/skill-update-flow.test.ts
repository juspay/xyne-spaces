import { describe, it, expect } from "vitest";
import { buildSkillUpdateApprovalFlow } from "./builder.js";
import { computeSkillDiff, formatSkillDiffForCard } from "../skill-diff/index.js";

function flatten(flow: any): any[] {
  const out: any[] = [];
  const walk = (c: any) => {
    out.push(c);
    if (Array.isArray(c?.props?.children)) c.props.children.forEach(walk);
    if (Array.isArray(c?.children)) c.children.forEach(walk);
  };
  (flow.screen?.components ?? flow.components ?? []).forEach(walk);
  return out;
}

describe("buildSkillUpdateApprovalFlow", () => {
  const diff = formatSkillDiffForCard(computeSkillDiff("old body", "new body\nmore"));
  const flow = buildSkillUpdateApprovalFlow({
    requestId: "req-1",
    approverUserId: "owner-1",
    skillSlug: "jenkins-investigation",
    skillName: "Jenkins Investigation",
    proposerName: "Anurag",
    diffText: diff,
    agentSlug: "architect",
    spacesBaseUrl: "https://example.org",
  });

  it("carries only authoritative identifiers in data (no content/diff blob)", () => {
    const data = (flow as any).data ?? (flow as any).screen?.data;
    expect(data.actionType).toBe("skill-update");
    expect(data.requestId).toBe("req-1");
    expect(data.approverUserId).toBe("owner-1");
    expect(data.skillSlug).toBe("jenkins-investigation");
    expect(data.agentSlug).toBe("architect");
    // The proposed content / full diff must NOT be embedded in the signed card.
    expect(JSON.stringify(data)).not.toContain("new body");
    expect(JSON.stringify(data)).not.toContain("```diff");
  });

  it("renders the diff inside a fenced block in a text node", () => {
    const nodes = flatten(flow);
    const textWithDiff = nodes.find((n) => n.type === "text" && String(n.props?.content ?? "").includes("```diff"));
    expect(textWithDiff).toBeTruthy();
    expect(String(textWithDiff.props.content)).toContain("+new body");
  });

  it("has no Approve or Decline buttons: the request is decided in Claw, linked from the card", () => {
    const nodes = flatten(flow);
    expect(nodes.filter((n) => n.type === "button")).toHaveLength(0);
    expect(nodes.some((n) => String(n.props?.content ?? "").includes("https://example.org/ai/admin?tab=requests"))).toBe(true);
  });
});
