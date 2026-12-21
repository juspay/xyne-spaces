import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPageGraph } from "../dist/index.js";

const page = (slug, type, fields = {}) => ({
  slug,
  type,
  partOf: null,
  affects: [],
  causedBy: [],
  supersedes: [],
  links: [],
  sourceIds: [],
  ...fields,
});

test("checkPageGraph: a clean brain has no problems", () => {
  const pages = [
    page("pelican", "thing", { sourceIds: ["s_1"] }),
    page("pelican-api", "thing", { partOf: "pelican", links: ["pelican"] }),
    page("go-live", "event", { affects: ["pelican"], sourceIds: ["s_1"] }),
  ];
  assert.deepEqual(checkPageGraph(pages, new Set(["s_1"])), []);
});

test("checkPageGraph: broken links, unknown sources and wrong reference types", () => {
  const pages = [
    page("pelican", "thing", { links: ["missing-page"], sourceIds: ["s_gone"] }),
    page("go-live", "event", { affects: ["launch"], causedBy: ["pelican"] }),
    page("launch", "event"),
  ];
  const result = checkPageGraph(pages, new Set());
  assert.deepEqual(result, [
    {
      slug: "pelican",
      problems: [
        'links to "missing-page", which is not a page',
        "a footnote cites source s_gone, which is not in this brain",
      ],
    },
    {
      slug: "go-live",
      problems: ['affects: "launch" must be a thing, not an event', 'causedBy: "pelican" must be an event, not a thing'],
    },
  ]);
});

test("checkPageGraph: partOf loops, and checking only some pages", () => {
  const pages = [page("a", "thing", { partOf: "b" }), page("b", "thing", { partOf: "a" }), page("c", "thing", { links: ["x"] })];
  const result = checkPageGraph(pages, new Set(), ["a"]);
  assert.deepEqual(result, [{ slug: "a", problems: ["partOf forms a loop: a → b → a"] }]);
});

import { deriveTargets as targetsOf, generatedFor as sectionsFor, parsePage as parse } from "../dist/index.js";

const pageOf = (path, frontmatter, body = "Text.") => {
  const { page, errors } = parse(path, `---\n${frontmatter}\n---\n${body}\n`);
  assert.ok(page, errors.join("; "));
  return page;
};

test("person pages: Meetings with the owner, and the rest under Involved in", () => {
  const nikunj = pageOf("thing/nikunj-gupta.md", "slug: nikunj-gupta\ntitle: Nikunj Gupta\ntype: thing\nkind: person\noneLiner: Engineer.\nupdatedAt: 2026-12-01");
  const sync = pageOf("event/sync.md", "slug: sync\ntitle: Weekly sync\ntype: event\nkind: meeting\ndate: 2026-12-10\noneLiner: Sync.\nparticipants: [Nikunj Gupta, Samit Barai]\nupdatedAt: 2026-12-10");
  const deploy = pageOf("event/deploy.md", "slug: deploy\ntitle: Pre-prod deploy\ntype: event\nkind: release\ndate: 2026-12-05\noneLiner: Deploy.\nparticipants: [Nikunj Gupta]\nupdatedAt: 2026-12-05");
  const pages = new Map([nikunj, sync, deploy].map((p) => [p.slug, p]));
  const out = sectionsFor(nikunj, pages, "2026-12-16", { owner: { name: "Samit Barai", aliases: [] } });
  assert.match(out, /## Meetings with Samit Barai/);
  assert.match(out, /Last met: 2026-12-10/);
  const involved = out.slice(out.indexOf("## Involved in"));
  assert.match(involved, /deploy/);
  assert.doesNotMatch(involved, /Weekly sync/);
  assert.ok(targetsOf(sync, pages).includes("nikunj-gupta"));
});
