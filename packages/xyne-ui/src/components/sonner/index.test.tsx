import { readFileSync } from "node:fs"
import type { ToasterProps } from "sonner"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"

import { Toaster } from "."

// sonner/index.tsx is shadcn's generated file with two documented edits:
//  1. its four sonner variables are classes that read tokens through --theme(),
//     merged with the host's className, instead of an inline style with var();
//  2. the theme cast is NonNullable<…>, so the file typechecks under
//     exactOptionalPropertyTypes.
// These tests pin both and check the tokens against the contract. Sonner renders
// no toast list on the server until a toast exists, so they read the props our
// Toaster hands to sonner's.

let passed: ToasterProps = {}
vi.mock("sonner", () => ({
  Toaster: (props: ToasterProps) => {
    passed = props
    return null
  },
}))

const render = (props: ToasterProps = {}): ToasterProps => {
  renderToStaticMarkup(<Toaster {...props} />)
  return passed
}
const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8")

describe("Toaster (shadcn base-nova sonner)", () => {
  beforeEach(() => {
    passed = {}
  })

  it("reads tokens through --theme(), never var(), so any host's token format works", () => {
    // The generated file set var(--popover) in an inline style. That resolves at runtime,
    // so in a host with bare-number tokens (`--popover: 0 0% 100%`) the toast had no
    // background, border or button fill.
    expect(source).not.toMatch(/var\(--/)
    const { className, style } = render()
    expect(style).toBeUndefined()
    expect(className).toContain("[--normal-bg:--theme(--color-popover)]!")
    expect(className).toContain("[--normal-text:--theme(--color-popover-foreground)]!")
    expect(className).toContain("[--normal-border:--theme(--color-border)]!")
    expect(className).toContain("[--border-radius:--theme(--radius-lg)]!")
  })

  it("keeps its token classes when the host passes a className", () => {
    const { className } = render({ className: "visual-regression-hide" })
    expect(className).toContain("visual-regression-hide")
    expect(className).toContain("toaster group")
    expect(className).toContain("[--normal-bg:--theme(--color-popover)]!")
  })

  it("defaults to the system theme without next-themes, and takes the host's theme", () => {
    // No ThemeProvider: next-themes reports no theme, so the generated default applies.
    expect(render().theme).toBe("system")
    expect(render({ theme: "dark" }).theme).toBe("dark")
    expect(render({ theme: "light" }).theme).toBe("light")
  })

  it("gives every toast type an icon, and lets the host replace them", () => {
    expect(Object.keys(render().icons ?? {}).sort()).toEqual(["error", "info", "loading", "success", "warning"])
    expect(render({ icons: { success: "ok" } }).icons).toEqual({ success: "ok" })
  })

  it("passes the host's other props through", () => {
    const props = render({ position: "top-right", closeButton: true, richColors: true })
    expect(props.position).toBe("top-right")
    expect(props.closeButton).toBe(true)
    expect(props.richColors).toBe(true)
  })

  it("only uses tokens listed in the contract", () => {
    const used = [...source.matchAll(/--theme\((--[a-z-]+)\)/g)].map((m) => m[1] as string)
    expect(used).toHaveLength(4)
    expect(used.filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
  })
})
