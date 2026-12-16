import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"
import { toast } from "./index"

const source = readFileSync(join(__dirname, "index.tsx"), "utf8")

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
    const used = new Set<string>()
    for (const [, name] of source.matchAll(/\b(?:bg|text|border|ring)-(popover-foreground|popover|muted-foreground|destructive|ring|border|foreground)\b/g)) {
      used.add(`--color-${name}`)
    }
    expect(used.size).toBeGreaterThan(0)
    expect([...used].filter((token) => !(token in REQUIRED_TOKENS))).toEqual([])
  })

  it("draws its icons from @xyne/icons", () => {
    expect(source).toMatch(/from "@xyne\/icons"/)
    expect(source).not.toMatch(/lucide-react/)
  })
})
