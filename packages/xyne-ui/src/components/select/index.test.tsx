import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"

import { Select, SelectTrigger, SelectValue } from "."

// select/index.tsx is shadcn's generated file with two documented edits: classes read tokens
// through --theme() (the small trigger's corners) and the glyphs are pika icons. The list only
// mounts in a browser (it sits in a portal), so these tests read the file for the classes hosts
// depend on and render the trigger on the server.

const source = readFileSync(new URL("./index.tsx", import.meta.url), "utf8")

const classNames = (): string[] =>
  [...source.matchAll(/"([^"\n]*\s[^"\n]*)"/g)].flatMap((m) => m[1]!.split(/\s+/))

describe("Select (shadcn base-nova)", () => {
  it("renders the trigger with its slot, size and placeholder", () => {
    const html = renderToStaticMarkup(
      <Select>
        <SelectTrigger size="sm">
          <SelectValue placeholder="Status" />
        </SelectTrigger>
      </Select>
    )
    expect(html).toContain('data-slot="select-trigger"')
    expect(html).toContain('data-size="sm"')
    expect(html).toContain("Status")
  })

  it("keeps the generated look: 32px trigger, 8px corners, ring and shadow on the list", () => {
    for (const cls of [
      "data-[size=default]:h-8",
      "data-[size=sm]:h-7",
      "rounded-lg",
      "ring-1",
      "shadow-md",
      "focus:bg-accent",
      "bg-popover",
    ])
      expect(source).toContain(cls)
  })

  it("opens the list over the trigger by default (alignItemWithTrigger)", () => {
    expect(source).toContain("alignItemWithTrigger = true")
  })

  it("reads tokens through --theme(), never var(), so any host's token format works", () => {
    expect(classNames().filter((c) => c.includes("var(--"))).toEqual([])
    expect(source).toContain("data-[size=sm]:rounded-[min(--theme(--radius-md),10px)]")
  })

  it("draws its glyphs with pika icons, never lucide", () => {
    expect(source).toContain('from "@xyne/icons"')
    expect(source).not.toContain("lucide-react")
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring|outline|fill|stroke)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const NOT_TOKENS = new Set(["transparent", "current", "none", "clip-padding", "hidden", "sm", "xs", "lg", "base", "1", "3"])
    const used = new Set<string>()
    for (const c of classNames()) {
      const name = c.match(COLOR)?.[1]
      if (name && !NOT_TOKENS.has(name)) used.add(`--color-${name}`)
    }
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
    expect(used.size).toBeGreaterThan(5)
  })
  it("takes positionerProps and portalProps (Xyne edit, Popover wave P11) and keeps shadcn's z-50 by default", () => {
    expect(source).toContain("positionerProps")
    expect(source).toContain("portalProps")
    expect(source).toContain('cn("isolate z-50", positionerClassName)')
  })
})
