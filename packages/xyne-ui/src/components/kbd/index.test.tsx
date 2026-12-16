import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"

import { Kbd, KbdGroup, kbdVariants } from "."

// kbd.tsx is shadcn's generated file with one Xyne edit (decided 15 Dec 2026):
// two variants chosen by what the key is doing. `default` is shadcn's chip with a
// border, for keys that are the content ("Press Esc to close", palette footers,
// the shortcuts list). `ghost` is no box: the surrounding text at 60% opacity, for
// shortcut annotations beside a command that already has a label (menu rows,
// tooltips, buttons). These tests pin both looks and check colors against the
// token contract.

const VARIANTS = ["default", "ghost"] as const

const classesOf = (variant: (typeof VARIANTS)[number]) => kbdVariants({ variant }).split(/\s+/)

describe("Kbd (shadcn base-nova)", () => {
  it("renders a <kbd> with the default variant", () => {
    const html = renderToStaticMarkup(<Kbd>⌘K</Kbd>)
    expect(html).toMatch(/^<kbd /)
    expect(html).toContain('data-slot="kbd"')
    expect(html).toContain('data-variant="default"')
    expect(html).toContain(">⌘K</kbd>")
  })

  it("draws default as a muted chip with a border", () => {
    const c = classesOf("default")
    for (const cls of ["h-5", "min-w-5", "rounded-sm", "border", "border-border", "bg-muted", "text-muted-foreground", "text-xs"])
      expect(c).toContain(cls)
  })

  it("keeps the default chip readable inside a tooltip, with no border there", () => {
    const c = classesOf("default")
    expect(c).toContain("in-data-[slot=tooltip-content]:bg-background/20")
    expect(c).toContain("in-data-[slot=tooltip-content]:text-background")
    expect(c).toContain("in-data-[slot=tooltip-content]:border-transparent")
  })

  it("draws ghost as no box: inherited font, size and color at 60%", () => {
    const c = classesOf("ghost")
    expect(c).toContain("opacity-60")
    expect(c).toContain("[font-family:inherit]") // undoes preflight's mono font on <kbd>
    // No box, no fixed size and no color of its own, so it fits tooltips, menu rows and buttons.
    for (const forbidden of [/^h-/, /^min-w-/, /^px-/, /^rounded/, /^border/, /^bg-/, /^text-/, /tooltip-content/])
      expect(c.filter((cls) => forbidden.test(cls))).toEqual([])
  })

  it("merges a host className last", () => {
    const html = renderToStaticMarkup(<Kbd className="h-6">K</Kbd>)
    expect(html).toContain("h-6")
    expect(html).not.toMatch(/\bh-5\b/)
  })

  it("groups keys in a <kbd>", () => {
    const html = renderToStaticMarkup(
      <KbdGroup>
        <Kbd>⌘</Kbd>
        <Kbd>K</Kbd>
      </KbdGroup>,
    )
    expect(html).toMatch(/^<kbd [^>]*data-slot="kbd-group"/)
    expect(html.match(/data-slot="kbd"/g)).toHaveLength(2)
  })

  it("reads no token through var()", () => {
    for (const v of VARIANTS) expect(classesOf(v).filter((c) => c.includes("var(--"))).toEqual([])
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring|outline|fill|stroke)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const NOT_TOKENS = new Set(["transparent", "current", "none", "xs", "sm"])
    const used = new Set<string>()
    for (const v of VARIANTS)
      for (const c of classesOf(v)) {
        const name = c.match(COLOR)?.[1]
        if (name && !NOT_TOKENS.has(name)) used.add(`--color-${name}`)
      }
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
    expect(used.size).toBeGreaterThanOrEqual(4) // sanity: the parser found the color classes
  })
})
