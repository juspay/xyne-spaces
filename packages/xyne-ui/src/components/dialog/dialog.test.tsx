import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { REQUIRED_TOKENS } from "../../tokens/contract";

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from ".";

// dialog/dialog.tsx is shadcn's generated file (pika close icon) with documented value edits (decided
// 17 Dec 2026, overlays O6 and O10): 8px corners, 20px padding, a 20px/12px footer band, a 448px
// default width and the 50% scrim. These tests pin those values and what the dashboard wrapper
// relies on.

const source = readFileSync(
  fileURLToPath(new URL("./dialog.tsx", import.meta.url)),
  "utf8",
);

describe("Dialog (shadcn base-nova)", () => {
  it("renders a trigger with its slot", () => {
    const html = renderToStaticMarkup(
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
      </Dialog>,
    );
    expect(html).toContain('data-slot="dialog-trigger"');
    expect(html).toContain(">Open<");
  });

  it("carries the tuned look: 8px corners, 20px padding, 448px width", () => {
    expect(source).toContain("rounded-lg bg-popover p-5");
    expect(source).toContain("sm:max-w-md");
    expect(source).not.toContain("sm:max-w-sm");
    expect(source).not.toMatch(/rounded-xl bg-popover/);
  });

  it("draws its scrim even when nested (Base UI hides a nested backdrop unless forceRender is set)", () => {
    expect(source).toMatch(/forceRender\s*\n\s*\{\.\.\.props\}/);
  });

  it("keeps shadcn's structure: ring, X top right, muted footer band", () => {
    expect(source).toContain("ring-1 ring-foreground/10");
    expect(source).toContain("absolute top-2 right-2");
    expect(source).toContain("-mx-5 -mb-5");
    expect(source).toContain("rounded-b-lg border-t bg-muted/50 px-5 py-3");
  });

  it("draws the common scrim and takes no overlayClassName", () => {
    expect(source).toContain("bg-black/50");
    expect(source).not.toContain("bg-black/10");
    expect(source).toContain("supports-backdrop-filter:backdrop-blur-xs");
    expect(source).not.toContain("overlayClassName");
    expect(typeof DialogContent).toBe("function");
    expect(typeof DialogTitle).toBe("function");
  });

  it("reads colors only through token names and never from var()", () => {
    expect(source).not.toMatch(/var\(--(?:color|radius)-/);
    expect(Object.keys(REQUIRED_TOKENS)).toContain("--color-popover");
    expect(source).toContain("bg-popover");
  });

  it("draws its close icon from @xyne/icons, never lucide", () => {
    expect(source).toContain("@xyne/icons");
    expect(source).not.toContain("lucide-react");
  });
  it("passes overlayProps to the backdrop (click-tracking attributes)", () => {
    expect(source).toContain("<DialogOverlay {...overlayProps} />");
  });
});
