import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../tokens/contract"

import { Tabs, TabsContent, TabsList, TabsTrigger, tabsIndicatorVariants, tabsListVariants } from "./tabs"

// tabs.tsx is shadcn's generated file with one Xyne edit: `default` is a soft
// pill with no track (Xyne's most used look), and shadcn's default (tinted track,
// raised active tab) is kept as `enclosed`; `line` draws its active bar in
// primary. Sizes match the Button (xs 24 to xl 40, default 32) and the default
// size matches the dashboard's own Tabs. It reads no token
// through var(). These tests pin the behavior hosts rely on and check its colors
// against the token contract.

const VARIANTS = ["default", "enclosed", "line"] as const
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
    ["default", "bg-transparent"],
    ["enclosed", "bg-muted"],
    ["line", "bg-transparent"],
  ] as const)("applies the %s list variant", (variant, cls) => {
    expect(tabsListVariants({ variant })).toContain(cls)
  })

  it("defaults to the soft pill: no track, muted fill on the active tab, no shadow", () => {
    expect(tabsListVariants({})).toContain("bg-transparent")
    expect(tabsListVariants({})).not.toContain("bg-muted")
    expect(render()).toContain('data-variant="default"')
    const classes = allClasses()
    expect(classes).toContain("group-data-[variant=default]/tabs-list:data-active:bg-muted")
    // the raised shadow belongs to enclosed only
    expect(classes).toContain("group-data-[variant=enclosed]/tabs-list:data-active:shadow-sm")
    expect(classes).not.toContain("group-data-[variant=default]/tabs-list:data-active:shadow-sm")
  })

  it("sizes match the Button's heights, with default at 32px", () => {
    const heights = { xs: "1.5rem", sm: "1.75rem", default: "2rem", lg: "2.25rem", xl: "2.5rem" } as const
    for (const [size, h] of Object.entries(heights))
      expect(tabsListVariants({ size: size as keyof typeof heights })).toContain(`[--tabs-h:${h}]`)
    expect(tabsListVariants({})).toContain("[--tabs-h:2rem]")
    expect(render()).toContain('data-size="default"')
  })

  it("matches the dashboard Tabs at the default size: 12px padding, 14px text, 8px corners", () => {
    const list = tabsListVariants({})
    // icon rows in the dashboard use 14px icons with an 8px gap
    for (const v of ["[--tabs-px:0.75rem]", "[--tabs-text:0.875rem]", "[--tabs-radius:--theme(--radius-lg)]", "[--tabs-icon:0.875rem]", "[--tabs-gap:0.5rem]"])
      expect(list).toContain(v)
    const classes = allClasses()
    for (const c of ["h-(--tabs-h)", "px-(--tabs-px)", "text-(length:--tabs-text)", "rounded-(--tabs-radius)", "gap-(--tabs-gap)"])
      expect(classes).toContain(c)
  })

  it("keeps enclosed's raised tab inside its track: 3px padding, a shorter tab, 6px corners", () => {
    expect(tabsListVariants({ variant: "enclosed" })).toContain("p-[3px]")
    // the tab is 6px shorter than the size, so the track (tab + 2 x 3px) is exactly the size
    expect(tabsListVariants({ size: "default" })).toContain("[--tabs-inner-h:1.625rem]")
    const classes = allClasses()
    expect(classes).toContain("group-data-[variant=enclosed]/tabs-list:h-(--tabs-inner-h)")
    expect(classes).toContain("group-data-[variant=enclosed]/tabs-list:rounded-md")
  })

  it("uses regular weight and a soft hover fill on the default variant, medium weight elsewhere", () => {
    const classes = allClasses()
    expect(classes).toContain("font-medium")
    expect(classes).toContain("group-data-[variant=default]/tabs-list:font-normal")
    expect(classes).toContain("group-data-[variant=default]/tabs-list:hover:bg-muted/60")
    expect(classes).toContain("text-muted-foreground")
    expect(classes).not.toContain("text-foreground/60")
  })

  it("styles the active trigger for both variants", () => {
    const classes = allClasses()
    expect(classes).toContain("data-active:bg-background") // enclosed: raised pill
    expect(classes).toContain("group-data-[variant=line]/tabs-list:data-active:after:opacity-100") // line: underline
    expect(classes).toContain("group-data-horizontal/tabs:after:h-0.5")
    expect(classes).toContain("group-data-vertical/tabs:after:w-0.5")
  })

  it("draws the line variant's active bar in primary, Xyne's brand color", () => {
    const classes = allClasses()
    expect(classes).toContain("after:bg-primary")
    expect(classes).not.toContain("after:bg-foreground")
  })

  it("animates by default: a sliding indicator draws the active look", () => {
    const html = render()
    expect(html).toContain('data-animated=""')
    expect(html).toContain('data-slot="tabs-indicator"')
    const classes = classesIn(html)
    expect(classes).toContain("translate-x-(--active-tab-left)")
    expect(classes).toContain("w-(--active-tab-width)")
    expect(tabsIndicatorVariants({ variant: "default" })).toContain("bg-muted")
    expect(tabsIndicatorVariants({ variant: "enclosed" })).toContain("bg-background")
    expect(tabsIndicatorVariants({ variant: "line" })).toContain("bg-primary")
    // the active tab paints nothing itself while the indicator is there
    expect(classes).toContain("group-data-animated/tabs:group-data-[variant=default]/tabs-list:data-active:bg-transparent")
    expect(classes).toContain("group-data-animated/tabs:after:hidden")
  })

  it("slides panels from the side the user moved towards, faster on exit", () => {
    const classes = allClasses()
    expect(classes).toContain("group-data-animate-panels/tabs:motion-safe:data-starting-style:data-[activation-direction=right]:translate-x-3")
    expect(classes).toContain("group-data-animate-panels/tabs:motion-safe:data-ending-style:data-[activation-direction=right]:-translate-x-3")
    expect(classes).toContain("group-data-animate-panels/tabs:motion-safe:data-starting-style:opacity-0")
    expect(classes).toContain("group-data-animate-panels/tabs:motion-safe:data-ending-style:duration-150")
    expect(classes).toContain("group-data-animate-panels/tabs:row-start-2")
  })

  it("turns motion off for prefers-reduced-motion", () => {
    const classes = allClasses()
    expect(classes).toContain("motion-reduce:transition-none") // indicator
    // every panel transition and offset sits behind motion-safe
    const panelMotion = classes.filter((c) => /data-(starting|ending)-style|transition-\[opacity/.test(c))
    expect(panelMotion.length).toBeGreaterThan(0)
    expect(panelMotion.filter((c) => !c.includes("motion-safe:"))).toEqual([])
  })

  it("lets indicatorClassName restyle the indicator", () => {
    const html = renderToStaticMarkup(
      <Tabs defaultValue="a">
        <TabsList variant="enclosed" indicatorClassName="rounded-full bg-primary shadow-none">
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
      </Tabs>,
    )
    expect(html).toContain("rounded-full bg-primary shadow-none")
    expect(html).not.toMatch(/tabs-indicator[^>]*bg-background/)
  })

  it("animatePanels={false} keeps the sliding indicator but no panel motion", () => {
    const html = renderToStaticMarkup(
      <Tabs defaultValue="a" animatePanels={false}>
        <TabsList>
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel</TabsContent>
      </Tabs>,
    )
    expect(html).toContain('data-animated=""')
    expect(html).toContain('data-slot="tabs-indicator"')
    expect(html).not.toContain('data-animate-panels=""')
  })

  it("animated={false} renders no indicator and keeps the static active styles", () => {
    const html = renderToStaticMarkup(
      <Tabs defaultValue="a" animated={false}>
        <TabsList>
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel</TabsContent>
      </Tabs>,
    )
    expect(html).not.toContain('data-animated=""')
    expect(html).not.toContain("tabs-indicator")
    expect(html).toContain("group-data-[variant=default]/tabs-list:data-active:bg-muted")
  })

  it("scrolls when the tabs don't fit, and centers only when they do", () => {
    const list = tabsListVariants({})
    for (const c of ["overflow-x-auto", "max-w-full", "justify-center-safe", "[scrollbar-width:none]", "[&::-webkit-scrollbar]:hidden"])
      expect(list).toContain(c)
    expect(list).not.toMatch(/(^|\s)justify-center(\s|$)/)
  })

  it("keeps everything a tab draws inside the tab, so scrolling never clips it", () => {
    const classes = allClasses()
    expect(classes).toContain("focus-visible:ring-inset")
    expect(classes).toContain("focus-visible:-outline-offset-1")
    expect(classes).toContain("group-data-horizontal/tabs:after:bottom-0") // static line bar
    expect(tabsIndicatorVariants({ variant: "line" })).toContain("group-data-horizontal/tabs:bottom-0") // sliding bar
    expect(classes.filter((c) => /-bottom-px|-right-px/.test(c))).toEqual([])
  })

  it("reads tokens through --theme(), never var(), so any host's token format works", () => {
    // var(--x) resolves at runtime, so it breaks in hosts that store tokens as bare numbers
    // (`--muted: 240 5% 96%`) or declare theme variables with `@theme reference`.
    expect(allClasses().filter((c) => c.includes("var(--"))).toEqual([])
    expect(tabsListVariants({ size: "sm" })).toContain("--theme(--radius-md)")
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

  it("lets a host class on a tab override the size", () => {
    const html = renderToStaticMarkup(
      <Tabs defaultValue="a">
        <TabsList size="sm">
          <TabsTrigger value="a" className="h-9 px-4">
            A
          </TabsTrigger>
        </TabsList>
      </Tabs>,
    )
    expect(html).toContain("h-9 px-4")
    expect(html).not.toContain("h-(--tabs-h)")
    expect(html).not.toContain("px-(--tabs-px)")
  })

  it("only uses color tokens listed in the contract", () => {
    const COLOR = /(?:^|:)(?:bg|text|border|ring|outline|fill|stroke)-([a-z]+(?:-[a-z]+)*)(?:\/\d+)?$/
    const NOT_TOKENS = new Set(["transparent", "current", "none", "clip-padding", "sm", "xs", "lg", "base", "inset"])
    const used = new Set<string>()
    for (const c of allClasses()) {
      const name = c.match(COLOR)?.[1]
      if (name && !NOT_TOKENS.has(name)) used.add(`--color-${name}`)
    }
    expect([...used].filter((t) => !(t in REQUIRED_TOKENS))).toEqual([])
    expect(used.size).toBeGreaterThan(5) // sanity: the parser found the color classes
  })
})
