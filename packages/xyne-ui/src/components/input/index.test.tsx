import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"
import { InputGroup, InputGroupInput } from "../input-group"
import { Textarea } from "../textarea"

import { Input, inputVariants } from "."

// input.tsx is shadcn's generated file with three documented Xyne edits (a height-only size set on Button's
// scale, a quieter ring shared with Textarea, and a show/hide button on password fields). These tests pin the behavior hosts rely on and check its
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

// The show/hide behaviour (toggle, focus and caret, submit, analytics) runs in a DOM in the dashboard's
// ui/Input test; the package has no DOM test environment. These pin the markup.
describe("Input type=\"password\": show/hide button", () => {
  const count = (html: string, re: RegExp) => (html.match(re) ?? []).length

  it("renders an InputGroup with the field and an end button that shows the password", () => {
    const html = renderToStaticMarkup(<Input type="password" id="pw" placeholder="Password" />)
    expect(html).toMatch(/^<div[^>]*data-slot="input-group"/)
    expect(count(html, /<input/g)).toBe(1)
    expect(html).toMatch(/<input[^>]*type="password"/)
    expect(html).toMatch(/<input[^>]*data-password=""/)
    expect(html).toMatch(/<input[^>]*placeholder="Password"/)
    expect(html).toContain('data-align="inline-end"')
    const button = html.match(/<button[^>]*>/)?.[0] ?? ""
    expect(button).toContain('type="button"')
    expect(button).toContain('aria-label="Show password"')
    expect(button).toContain('aria-pressed="false"')
    expect(button).toContain('aria-controls="pw"')
    expect(html).toContain("<svg")
  })

  it("gives the field an id for the button to point at when the site passes none", () => {
    const html = renderToStaticMarkup(<Input type="password" />)
    const id = html.match(/<input[^>]*\sid="([^"]+)"/)?.[1]
    expect(id).toBeTruthy()
    expect(html).toContain(`aria-controls="${id}"`)
  })

  it.each([
    ["xs", "h-6"],
    ["sm", "h-7"],
    ["default", "h-8"],
    ["lg", "h-9"],
    ["xl", "h-10"],
  ] as const)("keeps the %s height (%s) on the group, with the button inside it", (size, h) => {
    const html = renderToStaticMarkup(<Input type="password" size={size} />)
    const group = classOf(html)
    expect(group).toContain(h)
    expect(group.filter((c) => /^h-\d/.test(c))).toEqual([h])
    expect(html).toMatch(new RegExp(`<input[^>]*data-size="${size}"`))
    const button = (html.match(/<button[^>]*class="([^"]*)"/)?.[1] ?? "").split(/\s+/)
    expect(button).toContain(size === "xs" ? "size-5" : "size-6")
  })

  it("puts className on the group (the box) and every other prop on the <input>", () => {
    const html = renderToStaticMarkup(
      <Input type="password" className="mt-2 font-mono" name="token" aria-invalid data-track-category="Settings" />
    )
    expect(classOf(html)).toEqual(expect.arrayContaining(["mt-2", "font-mono"]))
    const input = html.match(/<input[^>]*>/)?.[0] ?? ""
    expect(input).toContain('name="token"')
    expect(input).toContain('aria-invalid="true"')
    expect(input).toContain('data-track-category="Settings"')
    expect(input).not.toContain("mt-2")
  })

  it("disables the button with the field", () => {
    const html = renderToStaticMarkup(<Input type="password" disabled />)
    expect(html).toMatch(/<input[^>]*disabled=""/)
    expect(html).toMatch(/<button[^>]*disabled=""/)
  })

  it("passes revealButtonProps to the button, keeping its own label and state", () => {
    const html = renderToStaticMarkup(
      <Input
        type="password"
        revealButtonProps={{ "data-track-category": "PREFERENCES", "data-track-name": "ToggleShow", "aria-label": "x" }}
      />
    )
    const button = html.match(/<button[^>]*>/)?.[0] ?? ""
    expect(button).toContain('data-track-category="PREFERENCES"')
    expect(button).toContain('data-track-name="ToggleShow"')
    expect(button).toContain('aria-label="Show password"')
    expect(button).toContain('type="button"')
  })

  it("calls a revealButtonProps function with the revealed state (hidden at first)", () => {
    const seen: boolean[] = []
    const html = renderToStaticMarkup(
      <Input
        type="password"
        revealButtonProps={(revealed) => {
          seen.push(revealed)
          return { "data-track-label": revealed ? "Hide password" : "Show password", className: "extra" }
        }}
      />
    )
    expect(seen).toEqual([false])
    const button = html.match(/<button[^>]*>/)?.[0] ?? ""
    expect(button).toContain('data-track-label="Show password"')
    expect(button).toContain("extra")
  })

  it("draws a plain field with revealable={false}", () => {
    const html = renderToStaticMarkup(<Input type="password" revealable={false} />)
    expect(html).toMatch(/^<input/)
    expect(html).toContain('data-slot="input"')
    expect(html).not.toContain("<button")
    expect(html).not.toContain("data-password")
  })

  it("leaves other types alone", () => {
    for (const type of ["text", "email", "search", "number"]) {
      const html = renderToStaticMarkup(<Input type={type} />)
      expect(html).toMatch(/^<input/)
      expect(html).not.toContain("<button")
    }
  })

  it("adds no second button inside an InputGroup the site builds itself", () => {
    const html = renderToStaticMarkup(
      <InputGroup>
        <InputGroupInput type="password" />
      </InputGroup>
    )
    expect(count(html, /data-slot="input-group"/g)).toBe(1)
    expect(html).not.toContain("<button")
    expect(html).toMatch(/<input[^>]*type="password"/)
  })
})
