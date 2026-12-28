import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { cn } from "cn";
import { Drawer, DrawerContent, DrawerTrigger } from ".";

// drawer/drawer.tsx is shadcn's generated Base UI Drawer with two documented edits: the 50% scrim
// (overlays O10, 17 Dec 2026) and the bleed strip reading --theme(--color-popover).

const source = readFileSync(
  fileURLToPath(new URL("./drawer.tsx", import.meta.url)),
  "utf8",
);

describe("Drawer (shadcn base-nova)", () => {
  it("renders a trigger with its slot", () => {
    const html = renderToStaticMarkup(
      <Drawer>
        <DrawerTrigger>Open</DrawerTrigger>
      </Drawer>,
    );
    expect(html).toContain('data-slot="drawer-trigger"');
  });

  it("draws the common scrim and takes no overlayClassName", () => {
    expect(source).toContain("bg-black/50");
    expect(source).not.toContain("bg-black/10");
    expect(source).toContain("supports-backdrop-filter:backdrop-blur-xs");
    expect(source).not.toContain("overlayClassName");
    expect(typeof DrawerContent).toBe("function");
  });

  it("reads the theme popover color through --theme(), never var(--color-…)", () => {
    expect(source).toContain("--theme(--color-popover)");
    expect(source).not.toMatch(/var\(--(?:color|radius)-/);
  });

  it("has no lucide import", () => {
    expect(source).not.toContain("lucide-react");
  });

  it("draws its scrim even when nested (Base UI hides a nested backdrop unless forceRender is set)", () => {
    expect(source).toMatch(/forceRender\s*\n\s*\{\.\.\.props\}/);
  });
  it("passes overlayProps to the backdrop and lets presses through the viewport only then", () => {
    expect(source).toMatch(/\{\.\.\.overlayProps\}/);
    expect(source).toContain('"data-[modal=true]:pointer-events-none"');
    expect(source).toContain('"data-[modal=true]:pointer-events-auto"');
  });
  it("takes viewportClassName on the viewport, after z-50, so a z class replaces it", () => {
    expect(source).toMatch(/viewportClassName,\s*\n\s*\)\}/);
    expect(source).toMatch(/viewportClassName\?: string/);
    expect(
      cn("pointer-events-none fixed inset-0 z-50 select-none", "z-70"),
    ).toBe("pointer-events-none fixed inset-0 select-none z-70");
  });
});
