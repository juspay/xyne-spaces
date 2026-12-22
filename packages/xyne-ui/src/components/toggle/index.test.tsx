import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"
import { buttonVariants } from "../button"

import { Toggle, toggleVariants } from "."

// toggle.tsx is shadcn's generated file with the Xyne edits listed at its top. These tests pin them and
// check its colours against the token contract.

const VARIANTS = ["default", "outline"] as const
const SIZES = ["default", "xs", "sm", "lg", "xl", "icon", "icon-xs", "icon-sm", "icon-lg", "icon-xl"] as const

const allClasses = (): string[] => {
  const out = new Set<string>()
  for (const variant of VARIANTS)
    for (const size of SIZES)
      for (const c of toggleVariants({ variant, size }).split(/\s+/)) out.add(c)
  return [...out]
}

const classOf = (html: string): string[] => (html.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/)

describe("Toggle (shadcn base-nova)", () => {
  it("renders a button with aria-pressed from pressed", () => {
    const on = renderToStaticMarkup(<Toggle pressed aria-label="Bold">B</Toggle>)
    expect(on).toContain('data-slot="toggle"')
    expect(on).toContain('aria-pressed="true"')
    expect(on).toContain('type="button"')
    expect(renderToStaticMarkup(<Toggle pressed={false} aria-label="Bold">B</Toggle>)).toContain(
      'aria-pressed="false"'
    )
  })

  it("draws pressed with the neutral muted fill, in both variants", () => {
    for (const variant of VARIANTS) expect(toggleVariants({ variant })).toContain("aria-pressed:bg-muted")
    expect(toggleVariants({ variant: "outline" })).toContain("border-input")
  })

  it("reads tokens through --theme(), never var(), so any host's token format works", () => {
    expect(allClasses().filter((c) => c.includes("var(--"))).toEqual([])
    expect(toggleVariants({ size: "sm" })).toContain("--theme(--radius-md)")
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring|outline|fill|stroke)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const NOT_TOKENS = new Set(["transparent", "current", "none", "sm", "xs", "lg", "base"])
    const used = new Set<string>()
    for (const c of [...allClasses(), ...classOf(renderToStaticMarkup(<Toggle aria-label="x" />))]) {
      const name = c.match(COLOR)?.[1]
      if (name && !NOT_TOKENS.has(name)) used.add(`--color-${name}`)
    }
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
    expect(used.size).toBeGreaterThan(4)
  })

  it("merges a host className last", () => {
    const cls = classOf(renderToStaticMarkup(<Toggle aria-label="x" className="h-10" />))
    expect(cls).toContain("h-10")
    expect(cls).not.toContain("h-8")
  })
})

// Xyne size edit: the package Button's size set, so the same name is the same box on both.
describe("Toggle sizes match Button", () => {
  const box = (cls: string): string[] =>
    cls.split(/\s+/).filter((c) => /^(h|size|min-w|px)-|^rounded-\[|^text-(xs|\[0\.8rem\])$|svg/.test(c))

  it.each(["icon-xs", "icon-sm", "icon", "icon-lg", "icon-xl"] as const)("%s is Button's square", (size) => {
    const t = toggleVariants({ size }).split(/\s+/)
    const square = buttonVariants({ size }).split(/\s+/).find((c) => c.startsWith("size-"))
    expect(square).toBeDefined()
    expect(t).toContain(square)
    for (const c of box(buttonVariants({ size })).filter((c) => !c.startsWith("in-data-")))
      expect(t).toContain(c)
  })

  it.each([
    ["xs", "h-6"],
    ["sm", "h-7"],
    ["default", "h-8"],
    ["lg", "h-9"],
    ["xl", "h-10"],
  ] as const)("text size %s is %s tall, as Button", (size, h) => {
    expect(toggleVariants({ size }).split(/\s+/)).toContain(h)
    expect(buttonVariants({ size }).split(/\s+/)).toContain(h)
  })

  it("keeps a text Toggle at least square (min-w) so a short label never makes it narrow", () => {
    for (const size of ["xs", "sm", "default", "lg", "xl"] as const)
      expect(toggleVariants({ size })).toMatch(/\bmin-w-/)
  })
})

// Xyne edit: a lone Toggle rests in muted text, and takes ink on hover and when pressed. ToggleGroup shares
// toggleVariants, so these classes stay out of it.
describe("Toggle rest, hover and pressed text", () => {
  it("is muted at rest and ink when pressed or hovered", () => {
    const cls = classOf(renderToStaticMarkup(<Toggle aria-label="x" />))
    expect(cls).toEqual(expect.arrayContaining(["text-muted-foreground", "aria-pressed:text-foreground", "hover:text-foreground"]))
  })

  it("keeps the stock focus ring and motion", () => {
    const cls = toggleVariants().split(/\s+/)
    expect(cls).toEqual(expect.arrayContaining(["focus-visible:ring-[3px]", "focus-visible:ring-ring/50", "transition-all"]))
    expect(cls.filter((c) => c.startsWith("duration-"))).toEqual([])
  })

  it("leaves toggleVariants free of the rest colour, for ToggleGroup", () => {
    expect(toggleVariants().split(/\s+/)).not.toContain("text-muted-foreground")
  })

  it("lets a site class override the rest colour", () => {
    const cls = classOf(renderToStaticMarkup(<Toggle aria-label="x" className="text-foreground" />))
    expect(cls).toContain("text-foreground")
    expect(cls).not.toContain("text-muted-foreground")
  })
})

// Xyne edit: variant="reaction" for emoji reaction chips. Pressed is the neutral accent fill with the host's
// action-colour border (the dashboard chip's original tokens, ruled 22 Dec), so it stays out of
// toggleVariants, which ToggleGroup shares.
describe('Toggle variant="reaction"', () => {
  const reaction = (size?: "xs" | "icon-sm", extra: Record<string, unknown> = {}): string[] =>
    classOf(renderToStaticMarkup(<Toggle variant="reaction" size={size} aria-label="x" {...extra} />))

  it("is a pill in ink text, with the accent fill and the action-colour border when pressed", () => {
    const cls = reaction("xs")
    expect(cls).toEqual(
      expect.arrayContaining([
        "rounded-4xl",
        "h-6",
        "text-foreground",
        "aria-pressed:bg-accent",
        "aria-pressed:border-action-primary",
        "enabled:aria-pressed:hover:bg-accent/80",
      ])
    )
    expect(cls).not.toContain("text-muted-foreground")
    expect(cls).not.toContain("aria-pressed:bg-muted")
    expect(cls.filter((c) => /(^|:)(bg|border)-primary/.test(c))).toEqual([])
    expect(cls.filter((c) => c.startsWith("rounded-[") || c === "rounded-lg")).toEqual([])
  })

  it("rests on the muted fill as a chip and transparent as an icon, with the Toggle's square corners", () => {
    expect(reaction("xs")).toEqual(expect.arrayContaining(["bg-muted", "enabled:hover:bg-accent"]))
    const icon = reaction("icon-sm")
    expect(icon).toEqual(
      expect.arrayContaining(["size-7", "rounded-[min(--theme(--radius-md),12px)]", "bg-transparent", "enabled:hover:bg-accent"])
    )
    expect(icon).not.toContain("bg-muted")
    expect(icon).not.toContain("rounded-4xl")
  })

  it("lets the focus ring's border replace the action-colour one", () => {
    expect(reaction("xs")).toEqual(
      expect.arrayContaining(["focus-visible:aria-pressed:border-ring", "focus-visible:ring-[3px]"])
    )
  })

  it("keeps a disabled (read-only) chip's look and pointer events, without hover", () => {
    const html = renderToStaticMarkup(<Toggle variant="reaction" size="xs" pressed disabled aria-label="x" />)
    expect(html).toContain('aria-pressed="true"')
    expect(html).toMatch(/\sdisabled=""/)
    expect(classOf(html)).toEqual(
      expect.arrayContaining(["disabled:opacity-100", "disabled:pointer-events-auto", "disabled:cursor-default"])
    )
    expect(classOf(html).filter((c) => /^hover:bg-/.test(c))).toEqual(["hover:bg-muted"])
  })

  it("stays out of toggleVariants, so ToggleGroup cannot draw it", () => {
    expect(allClasses().filter((c) => /primary|rounded-4xl/.test(c))).toEqual([])
  })

  it("leaves the other variants neutral when pressed", () => {
    for (const variant of VARIANTS) {
      const cls = classOf(renderToStaticMarkup(<Toggle variant={variant} aria-label="x" />))
      expect(cls).toContain("aria-pressed:bg-muted")
      expect(cls.filter((c) => c.includes("primary"))).toEqual([])
    }
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const used = new Set<string>()
    for (const size of ["xs", "icon-sm"] as const)
      for (const c of reaction(size)) {
        const name = c.match(COLOR)?.[1]
        if (name && !["transparent", "xs", "sm", "lg", "base"].includes(name)) used.add(`--color-${name}`)
      }
    expect(used).toContain("--color-action-primary")
    expect(used).toContain("--color-accent")
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
  })
})
