import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"

import { Button, buttonVariants } from "."

// button.tsx is shadcn's generated file with one documented edit: classes
// read tokens through --theme(), never var(). These tests pin the behavior
// hosts rely on and check its colors against the token contract.

const VARIANTS = ["default", "outline", "secondary", "ghost", "destructive", "link"] as const
const SIZES = ["default", "xs", "sm", "lg", "xl", "icon", "icon-xs", "icon-sm", "icon-lg", "icon-xl", "inline"] as const

const allClasses = (): string[] => {
  const out = new Set<string>()
  for (const variant of VARIANTS)
    for (const size of SIZES)
      for (const c of buttonVariants({ variant, size }).split(/\s+/)) out.add(c)
  return [...out]
}

describe("Button (shadcn base-nova)", () => {
  it("renders a button with the default variant and size", () => {
    const html = renderToStaticMarkup(<Button>Save</Button>)
    expect(html).toContain('data-slot="button"')
    expect(html).toContain("bg-primary")
    expect(html).toContain("h-8")
    expect(html).toContain(">Save</button>")
  })

  it.each([
    ["secondary", "bg-secondary"],
    ["outline", "border-border"],
    ["ghost", "hover:bg-muted"],
    ["destructive", "bg-destructive/10"],
    ["link", "text-primary"],
  ] as const)("applies the %s variant", (variant, cls) => {
    expect(buttonVariants({ variant })).toContain(cls)
  })

  it("reads tokens through --theme(), never var(), so any host's token format works", () => {
    // var(--x) resolves at runtime, so it breaks in hosts that store tokens as bare numbers
    // (`--secondary: 240 5% 96%`) or declare theme variables with `@theme reference`.
    expect(allClasses().filter((c) => c.includes("var(--"))).toEqual([])
    expect(buttonVariants({ variant: "secondary" })).toContain("--theme(--color-secondary)")
    expect(buttonVariants({ size: "xs" })).toContain("--theme(--radius-md)")
  })

  it("has a 40px xl size (Xyne addition), with an icon-only pair", () => {
    // Not in shadcn's scale: added on the team's decision for 40px buttons (round call controls,
    // larger touch targets). It continues shadcn's steps: taller, more padding, a wider gap.
    expect(buttonVariants({ size: "xl" })).toContain("h-10")
    expect(buttonVariants({ size: "xl" })).toContain("px-4")
    expect(buttonVariants({ size: "icon-xl" })).toContain("size-10")
    expect(buttonVariants({ size: "icon-xl" })).toContain("[&_svg:not([class*='size-'])]:size-5")
  })

  it("merges a host className last", () => {
    const html = renderToStaticMarkup(<Button className="h-10">Add</Button>)
    expect(html).toContain("h-10")
    expect(html).not.toMatch(/\bh-8\b/)
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring|outline|fill|stroke)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const NOT_TOKENS = new Set(["transparent", "current", "none", "clip-padding", "sm", "xs", "lg", "base"])
    const used = new Set<string>()
    for (const c of allClasses()) {
      const name = c.match(COLOR)?.[1]
      if (name && !NOT_TOKENS.has(name)) used.add(`--color-${name}`)
    }
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
    expect(used.size).toBeGreaterThan(8) // sanity: the parser found the color classes
  })
})

// Xyne variant edit: the open fill belongs to popup triggers only. A collapsible section header also sets
// aria-expanded, and must stay flat while it is open. Radix and Base UI popup triggers both set aria-haspopup.
describe("Button open fill", () => {
  it.each(["outline", "secondary", "ghost"] as const)("%s fills only an expanded popup trigger", variant => {
    const classes = buttonVariants({ variant }).split(/\s+/)
    expect(classes.some(c => c.startsWith("aria-expanded:[&[aria-haspopup]]:bg-"))).toBe(true)
    expect(classes.filter(c => /^aria-expanded:(bg|text)-/.test(c))).toEqual([])
  })
})

// Xyne variant edit: outline and ghost set text-foreground at rest, so a button keeps its colour under a muted
// parent. A site class still overrides it through cn (tailwind-merge).
describe("Button rest text colour", () => {
  it.each(["outline", "ghost"] as const)("%s sets text-foreground at rest", variant => {
    expect(buttonVariants({ variant }).split(/\s+/)).toContain("text-foreground")
  })
  it("lets a site class override it", async () => {
    const { cn } = await import("cn")
    expect(cn(buttonVariants({ variant: "ghost" }), "text-muted-foreground")).toContain("text-muted-foreground")
    expect(cn(buttonVariants({ variant: "ghost" }), "text-muted-foreground").split(/\s+/)).not.toContain("text-foreground")
  })
})

// Xyne size edit: `inline` is a button inside running text, so it has no height or padding and takes its
// context's text size and weight instead of the stock text-sm.
describe("Button inline size", () => {
  it("has no box of its own and inherits the text", () => {
    const cls = buttonVariants({ size: "inline" }).split(/\s+/)
    expect(cls).toEqual(expect.arrayContaining(["h-auto", "p-0", "text-[length:inherit]", "font-[inherit]"]))
  })
})

