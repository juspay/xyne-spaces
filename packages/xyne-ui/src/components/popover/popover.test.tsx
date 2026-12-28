import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"

import { Popover, PopoverTrigger } from "."

// popover/popover.tsx is shadcn's generated file. It has no var() classes, so the
// --theme() edit changes nothing here (the Popover wave, run log P1); its card look is the dashboard's (P6). The popup
// only mounts in a browser (it sits in a portal), so these tests read the file
// for the classes hosts depend on and render the trigger on the server.

const source = readFileSync(new URL("./popover.tsx", import.meta.url), "utf8")

const classNames = (): string[] =>
  [...source.matchAll(/"([^"\n]*\s[^"\n]*)"/g)].flatMap((m) => m[1]!.split(/\s+/))

describe("Popover (shadcn base-nova)", () => {
  it("renders the trigger with its slot and leaves the popup closed", () => {
    const html = renderToStaticMarkup(
      <Popover>
        <PopoverTrigger>Open</PopoverTrigger>
      </Popover>
    )
    expect(html).toContain('data-slot="popover-trigger"')
    expect(html).toContain(">Open</button>")
    expect(html).not.toContain("popover-content")
  })

  it("passes the trigger's own props through, so analytics attributes stay on it", () => {
    const html = renderToStaticMarkup(
      <Popover>
        <PopoverTrigger data-track-click="open" aria-label="Open">
          x
        </PopoverTrigger>
      </Popover>
    )
    expect(html).toContain('data-track-click="open"')
    expect(html).toContain('aria-label="Open"')
  })

  it("draws the dashboard card (P6): content-sized, 6px corners, 1px border, 16px padding, no ring", () => {
    for (const cls of ["block", "w-fit", "rounded-md", "border", "p-4", "shadow-md", "bg-popover", "text-popover-foreground"])
      expect(classNames()).toContain(cls)
    expect(classNames()).not.toContain("ring-1")
    expect(classNames()).not.toContain("w-72")
  })

  it("reads tokens through --theme(), never var()", () => {
    expect(classNames().filter((c) => c.includes("var(--"))).toEqual([])
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring|outline|fill|stroke)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const NOT_TOKENS = new Set(["transparent", "current", "none", "clip-padding", "hidden", "sm", "xs", "lg", "base"])
    const used = new Set<string>()
    for (const c of classNames()) {
      const name = c.match(COLOR)?.[1]
      if (name && !NOT_TOKENS.has(name)) used.add(`--color-${name}`)
    }
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
    expect(used.size).toBeGreaterThan(1)
  })
  it("passes Base UI's positioning props through as flat optional props (P11), z-50 stays stock", () => {
    for (const name of ["anchor", "collisionPadding", "collisionAvoidance", "collisionBoundary", "sticky", "arrowPadding", "container"])
      expect(source).toContain(name)
    expect(source).toContain('cn("isolate z-50", positionerClassName)')
    expect(source).not.toContain("positionerProps")
  })
  it("takes a temporary positionerClassName for the Positioner layer, like Tooltip's", () => {
    expect(source).toContain("positionerClassName?: string")
    expect(source).toMatch(/Temporary:[^\n]*\n[^\n]*Tooltip's positionerClassName\/showArrow/)
  })
})
