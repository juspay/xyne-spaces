import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../tokens/contract"

import { Tabs, TabsContent, TabsList, TabsTrigger, tabsListVariants } from "./tabs"

// tabs.tsx is shadcn's generated file, unmodified (it reads no token through
// var(), so the --theme() edit isn't needed). These tests pin the behavior
// hosts rely on and check its colors against the token contract.

const VARIANTS = ["default", "line"] as const
const ORIENTATIONS = ["horizontal", "vertical"] as const

const render = (
  variant: (typeof VARIANTS)[number] = "default",
  orientation: (typeof ORIENTATIONS)[number] = "horizontal",
) =>
  renderToStaticMarkup(
    <Tabs defaultValue="a" orientation={orientation}>
      <TabsList variant={variant}>
        <TabsTrigger value="a">Overview</TabsTrigger>
        <TabsTrigger value="b">Activity</TabsTrigger>
        <TabsTrigger value="c" disabled>
          Archive
        </TabsTrigger>
      </TabsList>
      <TabsContent value="a">First panel</TabsContent>
      <TabsContent value="b">Second panel</TabsContent>
    </Tabs>,
  )

const classesIn = (html: string): string[] =>
  [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => (m[1] ?? "").split(/\s+/)).filter(Boolean)

const allClasses = (): string[] => {
  const out = new Set<string>()
  for (const variant of VARIANTS)
    for (const orientation of ORIENTATIONS) for (const c of classesIn(render(variant, orientation))) out.add(c)
  return [...out]
}

describe("Tabs (shadcn base-nova)", () => {
  it("renders root, list, triggers and the active panel", () => {
    const html = render()
    expect(html).toContain('data-slot="tabs"')
    expect(html).toContain('data-slot="tabs-list"')
    expect(html).toContain('data-slot="tabs-trigger"')
    expect(html).toContain('data-slot="tabs-content"')
    expect(html).toContain('role="tablist"')
    expect(html.match(/role="tab"/g)).toHaveLength(3)
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain("First panel")
  })

  it("marks the list with its variant and the root with its orientation", () => {
    expect(render("line")).toContain('data-variant="line"')
    expect(render("default", "vertical")).toContain('data-orientation="vertical"')
  })

  it.each([
    ["default", "bg-muted"],
    ["line", "bg-transparent"],
  ] as const)("applies the %s list variant", (variant, cls) => {
    expect(tabsListVariants({ variant })).toContain(cls)
  })

  it("styles the active trigger for both variants", () => {
    const classes = allClasses()
    expect(classes).toContain("data-active:bg-background") // default: raised pill
    expect(classes).toContain("group-data-[variant=line]/tabs-list:data-active:after:opacity-100") // line: underline
    expect(classes).toContain("group-data-horizontal/tabs:after:h-0.5")
    expect(classes).toContain("group-data-vertical/tabs:after:w-0.5")
  })

  it("reads tokens through --theme(), never var(), so any host's token format works", () => {
    // var(--x) resolves at runtime, so it breaks in hosts that store tokens as bare numbers
    // (`--muted: 240 5% 96%`) or declare theme variables with `@theme reference`.
    expect(allClasses().filter((c) => c.includes("var(--"))).toEqual([])
  })

  it("merges a host className last", () => {
    const html = renderToStaticMarkup(
      <Tabs defaultValue="a">
        <TabsList className="rounded-full">
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
      </Tabs>,
    )
    expect(html).toContain("rounded-full")
    expect(html).not.toMatch(/\brounded-lg\b/)
  })

  it("keeps the list height on an orientation variant, so a host height needs the same variant", () => {
    // tailwind-merge keeps group-data-horizontal/tabs:h-8 next to a plain h-10, and the
    // variant selector is more specific, so hosts resize with group-data-horizontal/tabs:h-10.
    const list = (className: string) =>
      renderToStaticMarkup(
        <Tabs defaultValue="a">
          <TabsList className={className}>
            <TabsTrigger value="a">A</TabsTrigger>
          </TabsList>
        </Tabs>,
      )
    expect(list("h-10")).toContain("group-data-horizontal/tabs:h-8")
    expect(list("group-data-horizontal/tabs:h-10")).not.toContain("group-data-horizontal/tabs:h-8")
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring|outline|fill|stroke)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const NOT_TOKENS = new Set(["transparent", "current", "none", "clip-padding", "sm", "xs", "lg", "base"])
    const used = new Set<string>()
    for (const c of allClasses()) {
      const name = c.match(COLOR)?.[1]
      if (name && !NOT_TOKENS.has(name)) used.add(`--color-${name}`)
    }
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
    expect(used.size).toBeGreaterThan(5) // sanity: the parser found the color classes
  })
})
