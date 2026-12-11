import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("./static-adapters.js", () => ({ STATIC_ADAPTERS: {} }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { isWriteTool, isWriteToolUnderPolicy, effectiveWriteTools } = await import("./connector-definitions.js");
type Definition = Parameters<typeof isWriteTool>[0] & object;

const ALL = ["read_a", "read_b", "write_x", "write_y"];
const fromAdapter = (readTools: string[]) => ({ readTools }) as unknown as Definition;
const fromPolicy = (writePolicy: { mode: "allowlist" | "denylist" | "allAsk" | "allowAll"; tools: string[] }) =>
  ({ readTools: [], writePolicy }) as unknown as Definition;

describe("isWriteToolUnderPolicy", () => {
  it("allowlist (the old list of writes) → every tool is gated", () => {
    const p = { mode: "allowlist" as const, tools: ["write_x"] };
    expect(isWriteToolUnderPolicy(p, "write_x")).toBe(true);
    expect(isWriteToolUnderPolicy(p, "read_a")).toBe(true);
  });

  it("denylist → everything except listed is gated", () => {
    const p = { mode: "denylist" as const, tools: ["read_a"] };
    expect(isWriteToolUnderPolicy(p, "read_a")).toBe(false);
    expect(isWriteToolUnderPolicy(p, "write_x")).toBe(true);
  });

  it("allAsk → every tool is gated", () => {
    const p = { mode: "allAsk" as const, tools: [] };
    expect(isWriteToolUnderPolicy(p, "read_a")).toBe(true);
    expect(isWriteToolUnderPolicy(p, "write_x")).toBe(true);
  });

  it("allowAll → no tool is gated", () => {
    const p = { mode: "allowAll" as const, tools: [] };
    expect(isWriteToolUnderPolicy(p, "write_x")).toBe(false);
  });
});

describe("isWriteTool (default-deny)", () => {
  it("no definition → gated", () => {
    expect(isWriteTool(undefined, "read_a")).toBe(true);
  });

  it("an adapter's reads run; anything else, including a tool it does not know, is gated", () => {
    const d = fromAdapter(["read_a", "read_b"]);
    expect(isWriteTool(d, "read_a")).toBe(false);
    expect(isWriteTool(d, "write_x")).toBe(true);
    expect(isWriteTool(d, "new_tool_added_later")).toBe(true);
  });

  it("an adapter with no reads gates every tool", () => {
    expect(isWriteTool(fromAdapter([]), "read_a")).toBe(true);
  });

  it("a catalog policy decides for catalog connectors", () => {
    expect(isWriteTool(fromPolicy({ mode: "denylist", tools: ["read_a"] }), "read_a")).toBe(false);
    expect(isWriteTool(fromPolicy({ mode: "denylist", tools: ["read_a"] }), "write_x")).toBe(true);
  });
});

describe("effectiveWriteTools", () => {
  it("an adapter's listing gates every tool that is not a read", () => {
    expect(effectiveWriteTools(fromAdapter(["read_a", "read_b"]), ALL)).toEqual(["write_x", "write_y"]);
  });

  it("allowlist gates every tool", () => {
    expect(effectiveWriteTools(fromPolicy({ mode: "allowlist", tools: ["write_x"] }), ALL)).toEqual(ALL);
  });

  it("denylist returns all tools minus the listed ones", () => {
    expect(effectiveWriteTools(fromPolicy({ mode: "denylist", tools: ["read_a", "read_b"] }), ALL)).toEqual([
      "write_x",
      "write_y",
    ]);
  });

  it("allowAll returns none", () => {
    expect(effectiveWriteTools(fromPolicy({ mode: "allowAll", tools: [] }), ALL)).toEqual([]);
  });
});
