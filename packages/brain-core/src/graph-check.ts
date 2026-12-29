/**
 * Checks across pages: the "check step" a build runs before finishing (brain-ingest-review-guide.md Q6).
 *
 * `parsePage` checks one page on its own when it is written. This checks how pages point at each
 * other, from the plain fields the backend keeps per page (brain_pages), so no page text is opened:
 *
 *   - every link points at a page that exists;
 *   - every footnote cites a source that is in the brain;
 *   - an event `affects` things, and is `causedBy` / `supersedes` other events;
 *   - a thing is `partOf` another thing, and `partOf` never loops back on itself.
 *
 * The same rules as `checkPages` (pages.ts), worded for the agent.
 */

/** What the check needs to know about one page. The backend has page ids for slugs, here and in the problems. */
export interface PageGraphRow {
  slug: string;
  type: string;
  partOf: string | null;
  affects: readonly string[];
  causedBy: readonly string[];
  supersedes: readonly string[];
  /** The slugs the page links to. */
  links: readonly string[];
  /** The sources its footnotes cite. */
  sourceIds: readonly string[];
}

/** The problems found on one page. */
export interface PageGraphProblems {
  slug: string;
  problems: string[];
}

/**
 * Check how the brain's pages point at each other.
 *
 * @param pages every page of the brain (targets are looked up among them)
 * @param sourceIds every source id in the brain
 * @param only check just these slugs (all pages when omitted); targets are still looked up among all pages
 * @returns one entry per page that has problems
 */
export function checkPageGraph(
  pages: readonly PageGraphRow[],
  sourceIds: ReadonlySet<string>,
  only?: readonly string[],
): PageGraphProblems[] {
  // The type of every page, by slug, to check what each reference points at.
  const typeBySlug = new Map<string, string>();
  for (const page of pages) {
    typeBySlug.set(page.slug, page.type);
  }

  const wanted = only ? new Set(only) : null;
  const results: PageGraphProblems[] = [];

  for (const page of pages) {
    if (wanted && !wanted.has(page.slug)) continue;

    const problems: string[] = [];

    // 1. Links.
    for (const target of page.links) {
      if (!typeBySlug.has(target)) {
        problems.push(`links to "${target}", which is not a page`);
      }
    }

    // 2. Footnote sources.
    for (const sourceId of page.sourceIds) {
      if (!sourceIds.has(sourceId)) {
        problems.push(`a footnote cites source ${sourceId}, which is not in this brain`);
      }
    }

    // 3. What the page's fields point at.
    if (page.type === "event") {
      problems.push(...wrongTargets("affects", page.affects, "thing", typeBySlug));
      problems.push(...wrongTargets("causedBy", page.causedBy, "event", typeBySlug));
      problems.push(...wrongTargets("supersedes", page.supersedes, "event", typeBySlug));
    } else if (page.partOf) {
      problems.push(...wrongTargets("partOf", [page.partOf], "thing", typeBySlug));
    }

    // 4. partOf loops.
    const loop = partOfLoop(page, pages);
    if (loop) {
      problems.push(`partOf forms a loop: ${loop.join(" → ")}`);
    }

    if (problems.length > 0) {
      results.push({ slug: page.slug, problems });
    }
  }
  return results;
}

/** The problems with one field's references: each must be an existing page of `expectedType`. */
function wrongTargets(
  field: string,
  targets: readonly string[],
  expectedType: string,
  typeBySlug: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  for (const target of targets) {
    const actualType = typeBySlug.get(target);
    if (actualType === undefined) {
      problems.push(`${field}: "${target}" is not a page`);
    } else if (actualType !== expectedType) {
      problems.push(`${field}: "${target}" must be ${withArticle(expectedType)}, not ${withArticle(actualType)}`);
    }
  }
  return problems;
}

/** "an event", "a thing". */
function withArticle(word: string): string {
  return /^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`;
}

/** The chain of slugs if following `partOf` from this page comes back to a page already seen; null otherwise. */
function partOfLoop(start: PageGraphRow, pages: readonly PageGraphRow[]): string[] | null {
  const partOfBySlug = new Map<string, string | null>();
  for (const page of pages) {
    partOfBySlug.set(page.slug, page.partOf);
  }

  const chain = [start.slug];
  let current = start.partOf;
  while (current) {
    chain.push(current);
    if (chain.indexOf(current) < chain.length - 1) {
      return chain;
    }
    current = partOfBySlug.get(current) ?? null;
  }
  return null;
}
