import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Switch } from "."

// switch/switch.tsx is shadcn's Switch on Base UI (base-nova). These tests pin what the
// dashboard wrapper relies on: a role=switch span with the state, a hidden checkbox beside it
// that carries the id, the two sizes, and the host's on and off colour tokens.

describe("Switch (shadcn base-nova)", () => {
  it("renders a role=switch span with the stock slots and the state", () => {
    const html = renderToStaticMarkup(<Switch checked onCheckedChange={() => {}} aria-label="Auto-save" />)
    expect(html).toMatch(/^<span /)
    expect(html).toContain('role="switch"')
    expect(html).toContain('aria-checked="true"')
    expect(html).toContain('aria-label="Auto-save"')
    expect(html).toContain('data-slot="switch"')
    expect(html).toContain('data-slot="switch-thumb"')
  })

  it("draws a hidden checkbox beside the switch, which takes the id", () => {
    const html = renderToStaticMarkup(<Switch id="auto-save" checked={false} onCheckedChange={() => {}} />)
    expect(html).toContain('<input id="auto-save"')
    expect(html).toContain('type="checkbox"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('tabindex="-1"')
    // a sibling of the span, not a child
    expect(html.indexOf("</span><input")).toBeGreaterThan(-1)
  })

  it("is 32x18.4 by default and 24x14 when small", () => {
    const def = renderToStaticMarkup(<Switch checked={false} onCheckedChange={() => {}} />)
    expect(def).toContain('data-size="default"')
    expect(def).toContain("data-[size=default]:h-[18.4px]")
    expect(def).toContain("data-[size=default]:w-[32px]")
    const sm = renderToStaticMarkup(<Switch size="sm" checked={false} onCheckedChange={() => {}} />)
    expect(sm).toContain('data-size="sm"')
    expect(sm).toContain("data-[size=sm]:h-[14px]")
    expect(sm).toContain("data-[size=sm]:w-[24px]")
  })

  it("is coral when on and the input colour when off", () => {
    const html = renderToStaticMarkup(<Switch checked={false} onCheckedChange={() => {}} />)
    expect(html).toContain("data-checked:bg-primary")
    expect(html).toContain("data-unchecked:bg-input")
  })

  it("marks the disabled state", () => {
    const html = renderToStaticMarkup(<Switch disabled checked={false} onCheckedChange={() => {}} />)
    expect(html).toContain("data-disabled")
    expect(html).toContain("data-disabled:opacity-50")
  })

  it("passes data-* and aria-* props to the switch span", () => {
    const html = renderToStaticMarkup(
      <Switch
        checked={false}
        onCheckedChange={() => {}}
        data-ph-capture-attribute-track-id="x"
        aria-describedby="hint"
      />,
    )
    expect(html).toContain('data-ph-capture-attribute-track-id="x"')
    expect(html).toContain('aria-describedby="hint"')
  })
})
