import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"

import { Badge, badgeVariants } from "."

// badge.tsx is shadcn's generated file with one Xyne edit (ruled 21 Dec 2026):
// two status variants, success (green) and info (blue), drawn as soft tints
// like the stock destructive, on the host's --status-success and
// --status-scheduled tokens (a failed status takes the stock destructive, ruled
// 22 Dec 2026). These tests pin the stock looks, the two tints, and check colors
// against the token contract.

const VARIANTS = ["default", "secondary", "destructive", "outline", "ghost", "link", "success", "info"] as const

const classesOf = (variant: (typeof VARIANTS)[number]) => badgeVariants({ variant }).split(/\s+/)

describe("Badge (shadcn base-nova)", () => {
  it("renders a <span> with the default variant", () => {
    const html = renderToStaticMarkup(<Badge>3</Badge>)
    expect(html).toMatch(/^<span /)
    expect(html).toContain('data-slot="badge"')
    expect(html).toContain('data-variant="default"')
    expect(html).toContain(">3</span>")
  })

  it("is 20px tall and fully rounded in every variant", () => {
    for (const v of VARIANTS) {
      const c = classesOf(v)
      expect(c).toContain("h-5")
      expect(c).toContain("rounded-4xl")
      expect(c).toContain("text-xs")
    }
  })

  it("draws default as the coral count", () => {
    const c = classesOf("default")
    expect(c).toContain("bg-primary")
    expect(c).toContain("text-primary-foreground")
  })

  it("draws the two status variants as 10% tints with text in the same token", () => {
    const TONES = { success: "status-success", info: "status-scheduled" } as const
    for (const [v, token] of Object.entries(TONES)) {
      const c = classesOf(v as keyof typeof TONES)
      expect(c).toContain(`bg-${token}/10`)
      expect(c).toContain(`text-${token}`)
      expect(c).toContain(`focus-visible:ring-${token}/20`)
      // The tokens change per theme, so no dark: pair is needed (the base's
      // dark:aria-invalid ring is shared by every variant).
      expect(c.filter((cls) => cls.startsWith("dark:") && !cls.startsWith("dark:aria-invalid:"))).toEqual([])
    }
  })

  it("writes each variant to data-variant", () => {
    for (const v of VARIANTS) expect(renderToStaticMarkup(<Badge variant={v}>x</Badge>)).toContain(`data-variant="${v}"`)
  })

  it("renders as another element through the render prop", () => {
    const html = renderToStaticMarkup(<Badge render={<button type="button" />}>Remove</Badge>)
    expect(html).toMatch(/^<button /)
    expect(html).toContain('type="button"')
    expect(html).toContain('data-slot="badge"')
  })

  it("passes other props through", () => {
    const html = renderToStaticMarkup(
      <Badge data-testid="count" aria-label="2 unread">
        2
      </Badge>,
    )
    expect(html).toContain('data-testid="count"')
    expect(html).toContain('aria-label="2 unread"')
  })

  it("merges a host className last", () => {
    const html = renderToStaticMarkup(<Badge className="bg-background text-primary">1</Badge>)
    const cls = (html.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/)
    expect(cls).toContain("bg-background")
    expect(cls).not.toContain("bg-primary")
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
    expect(used).toContain("--color-status-success")
    expect(used).toContain("--color-status-scheduled")
    expect(used).not.toContain("--color-status-failure")
  })
})
