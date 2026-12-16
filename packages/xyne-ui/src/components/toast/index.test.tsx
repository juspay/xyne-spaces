import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"
import { toast } from "./index"

const source = readFileSync(join(__dirname, "index.tsx"), "utf8")

// Tailwind utilities that share a color utility's prefix but are not colors.
const NOT_COLORS = new Set([
  "none", "transparent", "current", "inherit",
  "xs", "sm", "base", "lg", "xl", "2xl", "3xl",
  "left", "right", "center", "justify", "start", "end", "wrap", "nowrap", "balance", "pretty", "ellipsis", "clip",
  "t", "b", "l", "r", "x", "y", "s", "e",
  "solid", "dashed", "dotted", "double", "hidden", "collapse", "separate", "spacing",
  "offset", "inset", "opacity", "dashoffset", "linecap", "linejoin", "width", "box", "fill", "stroke",
])

/** Every color name a `bg-`, `text-`, `border-`, `ring-`, `fill-`, `stroke-` or `outline-` class uses. */
function colorNames(text: string): Set<string> {
  const names = new Set<string>()
  const re = /(?<![\w[-])(?:[a-z-]+:)*(?:bg|text|border|ring|fill|stroke|outline)-([a-z][a-z0-9-]*)(?:\/\d+)?(?![\w[-])/g
  for (const [, name] of text.matchAll(re)) {
    if (name && !NOT_COLORS.has(name) && !/^(offset|inset)-/.test(name)) names.add(name)
  }
  return names
}

describe("toast (shadcn base-nova, Base UI)", () => {
  it("exports the Base UI toast manager as `toast`", () => {
    for (const method of ["add", "close", "update", "promise"] as const) {
      expect(typeof toast[method]).toBe("function")
    }
  })

  it("reads no host token through var(); only Base UI's own --toast-* and the file's local variables", () => {
    const vars = [...source.matchAll(/var\((--[a-z-]+)/g)].map((m) => m[1] as string)
    const hostVars = vars.filter((v) => !/^--(toast-|height$|offset-y$|peek$|scale$|shrink$|gap$)/.test(v))
    expect(hostVars).toEqual([])
  })

  it("uses only colors the token contract lists", () => {
    const used = colorNames(source)
    expect(used.size).toBeGreaterThan(0)
    expect([...used].filter((name) => !(`--color-${name}` in REQUIRED_TOKENS))).toEqual([])
  })

  it("the color matcher catches a color that is not in the contract", () => {
    const planted = colorNames('<div className="bg-not-a-token hover:text-popover ring-ring/50 border-t text-sm" />')
    expect([...planted].sort()).toEqual(["not-a-token", "popover", "ring"])
    expect([...planted].filter((name) => !(`--color-${name}` in REQUIRED_TOKENS))).toEqual(["not-a-token"])
  })

  it("draws its icons from @xyne/icons", () => {
    expect(source).toMatch(/from "@xyne\/icons"/)
    expect(source).not.toMatch(/lucide-react/)
  })
})
