import { describe, expect, it } from "vitest";
import { buildCallSources, type CallPart } from "../src/connectors/calls.js";

const part = (over: Partial<CallPart & { folder: string }>): CallPart & { folder: string } => ({
  folder: "f1",
  callId: "c1",
  title: "Sandbox outage",
  startedAt: "2026-04-19T10:40:00.000Z",
  minutes: 120,
  createdBy: { id: "u1", name: "Venkatesan S" },
  url: "https://example/call/1",
  summary: "# Sandbox outage\n\n## Summary:\nFixed the 503s.\n\n## Participants:\n- Venkatesan S\n- ANURAG DWIVEDI",
  transcript: "[00:00] Abhishek Verma: Hello?\n[00:04] Anurag Dwivedi: Port names were wrong.\n[00:09] Xyne Automatic: Recording started.",
  ...over,
});

describe("buildCallSources", () => {
  it("puts the summary before the transcript and lists each speaker once", () => {
    const [s] = buildCallSources([part({})], "xyne-spaces");
    expect(s!.text.indexOf("Fixed the 503s.")).toBeLessThan(s!.text.indexOf("[00:00]"));
    expect(s!.text).toContain("**Summary:**");
    expect(s!.speakers).toEqual(["Abhishek Verma", "Anurag Dwivedi", "Venkatesan S"]);
  });

  it("joins same-titled calls on one day into one source, oldest part first", () => {
    const out = buildCallSources(
      [
        part({ folder: "f2", callId: "c2", startedAt: "2026-04-19T17:41:00.000Z", minutes: 15, summary: "" }),
        part({}),
        part({ folder: "f3", callId: "c3", startedAt: "2026-04-20T09:00:00.000Z" }),
      ],
      "xyne-spaces",
    );
    expect(out).toHaveLength(2);
    expect(out[0]!.parts.map((p) => p.callId)).toEqual(["c1", "c2"]);
    expect(out[0]!.text).toContain("135 min over 2 sessions");
    expect(out[0]!.folder).toBe("f1");
  });

  it("keeps untitled calls apart and names them by who started them", () => {
    const out = buildCallSources([part({ title: "", summary: "" }), part({ title: "", summary: "", callId: "c9", folder: "f9" })], "xyne-spaces");
    expect(out).toHaveLength(2);
    expect(out[0]!.title).toBe("Call started by Venkatesan S on 2026-04-19");
  });
});
