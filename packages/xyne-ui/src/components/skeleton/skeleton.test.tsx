import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { REQUIRED_TOKENS } from "../../tokens/contract"

import { Skeleton } from "."

// skeleton/skeleton.tsx is shadcn's generated file plus one Xyne edit: a div with
// animate-pulse rounded-md bg-muted, and motion-reduce:animate-none so it holds
// still for people who ask for reduced motion, merged with the caller's className through
// cn. These tests pin what hosts rely on, chiefly that a caller's own radius
// or fill replaces the base one (the dashboard's old wrapper let rounded-md win
// by CSS order instead), and check its tokens against the contract.

const classesOf = (html: string): string[] =>
  (html.match(/class="([^"]*)"/)?.[1] ?? "").split(/\s+/).filter(Boolean)

describe("Skeleton (shadcn base-nova)", () => {
  it("renders one empty div marked as a skeleton, with the base look", () => {
    const html = renderToStaticMarkup(<Skeleton />)
    expect(html).toMatch(/^<div [^>]*><\/div>$/)
    expect(html).toContain('data-slot="skeleton"')
    expect(classesOf(html)).toEqual(["animate-pulse", "rounded-md", "bg-muted", "motion-reduce:animate-none"])
  })

  it("stops the pulse for people who ask for reduced motion", () => {
    expect(classesOf(renderToStaticMarkup(<Skeleton />))).toContain("motion-reduce:animate-none")
  })

  it("lets a caller's radius replace rounded-md, so a round avatar placeholder is round", () => {
    for (const radius of ["rounded-full", "rounded-lg", "rounded-xl", "rounded-2xl", "rounded", "rounded-[10px]"]) {
      const cls = classesOf(renderToStaticMarkup(<Skeleton className={`size-8 ${radius}`} />))
      expect(cls).toContain(radius)
      expect(cls).not.toContain("rounded-md")
    }
  })

  it("lets a caller's fill replace bg-muted and keeps sizes and opacity", () => {
    const cls = classesOf(renderToStaticMarkup(<Skeleton className="h-4 w-1/2 bg-muted-foreground/30 opacity-60" />))
    expect(cls).toEqual(["animate-pulse", "rounded-md", "motion-reduce:animate-none", "h-4", "w-1/2", "bg-muted-foreground/30", "opacity-60"])
  })

  it("passes other props through to the div", () => {
    const html = renderToStaticMarkup(<Skeleton aria-hidden="true" style={{ width: 120 }} id="s" />)
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('style="width:120px"')
    expect(html).toContain('id="s"')
  })

  it("reads tokens through names only, never var(), and only names in the contract", () => {
    const cls = classesOf(renderToStaticMarkup(<Skeleton />))
    expect(cls.filter((c) => c.includes("var(--"))).toEqual([])
    expect("--color-muted" in REQUIRED_TOKENS).toBe(true)
    expect("--radius-md" in REQUIRED_TOKENS).toBe(true)
  })
})
