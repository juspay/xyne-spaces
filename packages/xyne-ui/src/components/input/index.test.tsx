import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"
import { Textarea } from "../textarea"

import { Input, inputVariants } from "."

// input.tsx is shadcn's generated file with two documented Xyne edits (a height-only size set on Button's
// scale, and a quieter ring shared with Textarea). These tests pin the behavior hosts rely on and check its
// colors against the token contract.

const SIZES = ["xs", "sm", "default", "lg", "xl"] as const

const allClasses = (): string[] => {
  const out = new Set<string>()
  for (const size of SIZES) for (const c of inputVariants({ size }).split(/\s+/)) out.add(c)
  return [...out]
}

const classOf = (html: string): string[] => (html.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/)

describe("Input (shadcn base-nova)", () => {
  it("renders an input with the stock look at the default 32px height", () => {
    const html = renderToStaticMarkup(<Input placeholder="Name" />)
    expect(html).toContain('data-slot="input"')
    expect(html).toContain('data-size="default"')
    const cls = classOf(html)
    for (const c of ["h-8", "rounded-lg", "border-input", "bg-transparent", "px-2.5"]) expect(cls).toContain(c)
  })

  it.each([
    ["xs", "h-6"],
    ["sm", "h-7"],
    ["default", "h-8"],
    ["lg", "h-9"],
    ["xl", "h-10"],
  ] as const)("has a %s size of %s, on Button's scale, changing only the height", (size, h) => {
    const cls = inputVariants({ size }).split(/\s+/)
    expect(cls).toContain(h)
    expect(cls).toContain("rounded-lg")
    expect(cls).toContain("px-2.5")
  })

  it("draws the quieter ring: ring-2 at 10% on focus, ring-2 in the stock red when invalid", () => {
    const cls = inputVariants().split(/\s+/)
    for (const c of ["focus-visible:border-ring", "focus-visible:ring-2", "focus-visible:ring-ring/10"]) expect(cls).toContain(c)
    for (const c of ["aria-invalid:border-destructive", "aria-invalid:ring-2", "aria-invalid:ring-destructive/20"]) expect(cls).toContain(c)
    expect(cls.filter((c) => c.includes("ring-3") || c.includes("ring-ring/50"))).toEqual([])
  })

  it("shares its focus and invalid ring with Textarea", () => {
    const ring = (cls: string[]) => cls.filter((c) => /^(focus-visible|aria-invalid):(ring|border)-/.test(c)).sort()
    const textarea = classOf(renderToStaticMarkup(<Textarea />))
    expect(ring(textarea)).toEqual(ring(inputVariants().split(/\s+/)))
  })

  it("merges a host className last", () => {
    const cls = classOf(renderToStaticMarkup(<Input size="lg" className="h-11 rounded-none focus-visible:ring-0" />))
    expect(cls).toContain("h-11")
    expect(cls).not.toContain("h-9")
    expect(cls).toContain("rounded-none")
    expect(cls).not.toContain("rounded-lg")
    expect(cls).toContain("focus-visible:ring-0")
    expect(cls).not.toContain("focus-visible:ring-2")
  })

  it("passes native attributes through to the <input>", () => {
    const html = renderToStaticMarkup(<Input type="email" aria-invalid name="email" data-track-id="x" />)
    expect(html).toMatch(/^<input/)
    expect(html).toContain('type="email"')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('data-track-id="x"')
  })

  it("reads tokens through --theme(), never var(), so any host's token format works", () => {
    expect(allClasses().filter((c) => c.includes("var(--"))).toEqual([])
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring|outline|fill|stroke|placeholder)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const NOT_TOKENS = new Set(["transparent", "current", "none", "sm", "xs", "lg", "base"])
    const used = new Set<string>()
    for (const c of allClasses()) {
      const name = c.match(COLOR)?.[1]
      if (name && !NOT_TOKENS.has(name)) used.add(`--color-${name}`)
    }
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
    expect(used.size).toBeGreaterThan(4) // sanity: the parser found the color classes
  })
})
