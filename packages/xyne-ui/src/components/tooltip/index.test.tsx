import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Tooltip, TooltipProvider, TooltipTrigger } from "."

// tooltip/index.tsx is shadcn's generated file with one Xyne edit (decided
// 16 Dec 2026): TooltipContent also takes `positionerClassName`,
// `collisionPadding`, `collisionAvoidance`, `showArrow` and `arrowClassName`,
// so a host can raise a tooltip above a raised dialog and draw the few
// popover-coloured ones. Every default is shadcn's. The popup only mounts in a
// browser (it sits in a portal), so these tests read the file for the classes
// the dashboard depends on and render the trigger on the server.

const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8")

describe("Tooltip (shadcn base-nova)", () => {
  it("renders the trigger with its slot and leaves the popup closed", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger>Save</TooltipTrigger>
        </Tooltip>
      </TooltipProvider>
    )
    expect(html).toContain('data-slot="tooltip-trigger"')
    expect(html).toContain(">Save</button>")
    expect(html).not.toContain("tooltip-content")
  })

  it("passes the trigger's own props through, so analytics attributes stay on it", () => {
    const html = renderToStaticMarkup(
      <Tooltip>
        <TooltipTrigger data-track-click="open" aria-label="Open">
          x
        </TooltipTrigger>
      </Tooltip>
    )
    expect(html).toContain('data-track-click="open"')
    expect(html).toContain('aria-label="Open"')
  })

  it("keeps the generated look: inverted colors, 6px corners, 12px text, a 10px arrow", () => {
    for (const cls of [
      "bg-foreground",
      "text-background",
      "rounded-md",
      "px-3",
      "py-1.5",
      "text-xs",
      "max-w-xs",
      "size-2.5",
    ])
      expect(source).toContain(cls)
  })

  it("lets a Kbd inside the tooltip tighten its right padding", () => {
    expect(source).toContain("has-data-[slot=kbd]:pr-1.5")
  })

  it("defaults to shadcn's placement: top, 4px away, centered", () => {
    expect(source).toContain('side = "top"')
    expect(source).toContain("sideOffset = 4")
    expect(source).toContain('align = "center"')
    expect(source).toContain("showArrow = true")
  })

  it("merges positionerClassName after isolate z-50, so a host's z-60 wins", () => {
    expect(source).toContain('cn("isolate z-50", positionerClassName)')
  })

  it("forwards collision props to the Positioner and arrowClassName to the arrow", () => {
    expect(source).toContain("collisionPadding={collisionPadding}")
    expect(source).toContain("collisionAvoidance={collisionAvoidance}")
    expect(source).toContain("arrowClassName)")
  })

  it("reads no token through var()", () => {
    expect(source).not.toMatch(/var\(--/)
  })
})
