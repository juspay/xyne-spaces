import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"

import { Select, SelectTrigger, SelectValue } from "."

// select/select.tsx is shadcn's generated file with documented edits (the dashboard's card look, P6; sizes lg and xl; p-1 on the list): classes read tokens
// through --theme() (the small trigger's corners) and the glyphs are pika icons. The list only
// mounts in a browser (it sits in a portal), so these tests read the file for the classes hosts
// depend on and render the trigger on the server.

const source = readFileSync(new URL("./select.tsx", import.meta.url), "utf8")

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

  it("draws the sizes of the Button scale: sm 28, default 32, lg 36, xl 40", () => {
    for (const cls of ["data-[size=sm]:h-7", "data-[size=default]:h-8", "data-[size=lg]:h-9", "data-[size=xl]:h-10"])
      expect(source).toContain(cls)
    const html = renderToStaticMarkup(
      <Select>
        <SelectTrigger size="xl">
          <SelectValue placeholder="x" />
        </SelectTrigger>
      </Select>
    )
    expect(html).toContain('data-size="xl"')
  })

  it("keeps the stock trigger ring: 3px at 50%, 3px invalid ring (today's ui/Select draws the same)", () => {
    for (const cls of ["focus-visible:ring-3", "focus-visible:ring-ring/50", "aria-invalid:ring-3"])
      expect(classNames()).toContain(cls)
  })

  it("draws the dashboard list (P6, decision 9): 6px corners, border, 4px inset on the list, 300px max", () => {
    for (const cls of ["rounded-md", "border", "shadow-md", "bg-popover", "focus:bg-accent"]) expect(classNames()).toContain(cls)
    expect(classNames()).not.toContain("ring-1")
    expect(source).toContain('<SelectPrimitive.List className="p-1">')
    expect(source).toContain("max-h-[min(300px,var(--available-height))]")
    expect(source).toContain("w-auto max-w-[min(24rem,var(--available-width))] min-w-(--anchor-width)")
    expect(source).not.toMatch(/cn\("scroll-my-1 p-1"/)
  })

  it("ends over-long values and rows in an ellipsis, never a clip, and never runs under the tick", () => {
    expect(source).toContain("block min-w-0 flex-1 truncate text-left [&_span]:min-w-0 [&_span]:truncate")
    expect(source).toContain("flex min-w-0 flex-1 gap-2 whitespace-nowrap [&_span]:min-w-0 [&_span]:truncate")
    expect(source).not.toContain("line-clamp-1")
    expect(source).not.toMatch(/ItemText className="[^"]*shrink-0/)
  })

  it("joins adjacent text pieces into one truncating span so `{a} · {b}` keeps its spacing", () => {
    expect(source).toContain("function wrapText")
    expect(source).toContain("React.Children.toArray(children).forEach")
    expect(source).toContain("{wrapText(children)}")
  })

  it("reads tokens through --theme(), never var(), so any host's token format works", () => {
    expect(classNames().filter((c) => c.includes("var(--") && !c.includes("var(--available-height)") && !c.includes("var(--available-width)"))).toEqual([])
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
  it("passes Base UI's positioning props through as flat optional props (P11), z-50 stays stock", () => {
    for (const name of ["anchor", "collisionPadding", "collisionAvoidance", "collisionBoundary", "sticky", "arrowPadding", "container"])
      expect(source).toContain(name)
    expect(source).toContain('className="isolate z-50"')
    expect(source).not.toContain("positionerProps")
  })
})
