import { describe, expect, it } from "vitest";
import { isSameTemplateFamily, rotateTemplate } from "./template-rotation.js";

describe("template rotation with a template named like something every object has", () => {
  const odd = ["constructor", "toString", "hasOwnProperty", "__proto__", "valueOf"];

  it("is its own family and nothing else, and looking it up never throws", () => {
    for (const name of odd) {
      expect(isSameTemplateFamily(name, name), name).toBe(true);
      expect(() => isSameTemplateFamily("some-other-template", name), name).not.toThrow();
      expect(isSameTemplateFamily("some-other-template", name), name).toBe(false);
    }
  });

  it("is not rotated: it comes back as it was given", () => {
    for (const name of odd) expect(rotateTemplate(name), name).toBe(name);
  });

  it("a real rotation set still works", () => {
    const base = "agent-workspace-gvisor-template";
    expect(isSameTemplateFamily(`${base}-c`, base)).toBe(true);
    expect(rotateTemplate(base)).toMatch(new RegExp(`^${base}-[a-f]$`));
  });
});
