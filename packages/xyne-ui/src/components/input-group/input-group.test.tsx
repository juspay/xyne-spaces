import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { inputVariants } from "../input"

import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "."

// input-group.tsx is shadcn's generated file with three documented Xyne edits: the package Input's focus and
// invalid rings, --theme() instead of var(--radius), and a types-only fix on InputGroupInput.

const classOf = (html: string): string[] => (html.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/)

describe("InputGroup (shadcn base-nova)", () => {
  const group = classOf(renderToStaticMarkup(<InputGroup />))

  it("draws the package Input's focus ring around the group: ring-2 at 10%", () => {
    const focus = group.filter((c) => c.startsWith("has-[[data-slot=input-group-control]:focus-visible]"))
    expect(focus.some((c) => c.endsWith(":ring-2"))).toBe(true)
    expect(focus.some((c) => c.endsWith(":ring-ring/10"))).toBe(true)
    expect(focus.some((c) => c.endsWith(":border-ring"))).toBe(true)
    expect(focus.filter((c) => c.endsWith(":ring-3") || c.endsWith(":ring-ring/50"))).toEqual([])
    const input = inputVariants().split(/\s+/)
    expect(input).toContain("focus-visible:ring-2")
    expect(input).toContain("focus-visible:ring-ring/10")
  })

  it("draws the invalid ring at ring-2 in the stock red, like the Input", () => {
    const invalid = group.filter((c) => c.startsWith("has-[[data-slot][aria-invalid=true]]"))
    expect(invalid.some((c) => c.endsWith(":ring-2"))).toBe(true)
    expect(invalid.some((c) => c.endsWith(":ring-destructive/20"))).toBe(true)
    expect(invalid.some((c) => c.endsWith(":border-destructive"))).toBe(true)
    expect(invalid.filter((c) => c.endsWith(":ring-3"))).toEqual([])
  })

  it("keeps the Input's corners and border", () => {
    for (const c of ["rounded-lg", "border", "border-input", "h-8"]) expect(group).toContain(c)
  })

  it("reads tokens through --theme(), never var()", () => {
    const html = renderToStaticMarkup(
      <InputGroup>
        <InputGroupInput />
        <InputGroupAddon align="inline-end">
          <InputGroupButton size="icon-xs">x</InputGroupButton>
        </InputGroupAddon>
        <InputGroupAddon>
          <InputGroupButton>y</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    )
    expect(html).not.toContain("var(--")
  })

  it("renders the control as the package Input, taking its size", () => {
    const html = renderToStaticMarkup(<InputGroupInput size="lg" />)
    expect(html).toContain('data-slot="input-group-control"')
    expect(html).toContain('data-size="lg"')
    expect(classOf(html)).toContain("border-0")
  })

  it("defaults its buttons to type=button, so they never submit a form", () => {
    const html = renderToStaticMarkup(<InputGroupButton>x</InputGroupButton>)
    expect(html).toContain('type="button"')
  })
})
