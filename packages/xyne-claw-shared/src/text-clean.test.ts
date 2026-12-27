import { expect, it } from "vitest";
import { dropElement, replaceLinks, stripTags, trimLineEnds } from "./text-clean.js";

/** The patterns these functions stand in for. */
const OLD = {
  tags: (s: string) => s.replace(/<[^>]+>/g, ""),
  lineEnds: (s: string) => s.replace(/[ \t]+\n/g, "\n"),
  style: (s: string) => s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ""),
  links: (s: string) => s.replace(/<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, url: string, inner: string) => `[${inner}|${url}]`),
};
const links = (s: string) => replaceLinks(s, (url, inner) => `[${inner}|${url}]`);

const TEXTS = [
  "",
  "plain, 1 < 2 and 3 > 2",
  "<p class='x'>one</p>\n<br/>two <> three <unclosed",
  "a  \t\n\t \n b \t",
  "<style>p{}</style>x<STYLE type=a>\nq</STYLE>y<style>never closed <b>z</b>",
  `<a href="https://a.test/?q=1&r=2">one <b>two</b></a> <a name="n">no link</a> <A class='c' HREF = '#top'>top</A>`,
  `<a href="x">open <a href="y">inner</a> after</a> <a href="z">never closed`,
  `<a data-href="track" href="real">two</a> <a href='first' href="second">two</a>`,
  `<abbr href="x">no</abbr><a>bare</a><a href="">empty</a>`,
];

it("gives the same text as the patterns it stands in for", () => {
  for (const text of TEXTS) {
    expect(stripTags(text)).toBe(OLD.tags(text));
    expect(trimLineEnds(text)).toBe(OLD.lineEnds(text));
    expect(dropElement(text, "style")).toBe(OLD.style(text));
    expect(links(text)).toBe(OLD.links(text));
  }
});

it("takes time that grows with the text's length", () => {
  const n = 200_000;
  const start = performance.now();
  expect(stripTags("<a".repeat(n))).toHaveLength(2 * n);
  expect(trimLineEnds(`${" ".repeat(n)}x`)).toHaveLength(n + 1);
  expect(dropElement("<style>".repeat(n), "style")).toHaveLength(7 * n);
  expect(links(`<a href="x">`.repeat(n))).toHaveLength(12 * n);
  expect(links("<a ".repeat(n))).toHaveLength(3 * n);
  expect(links(`<a ${"href='x ".repeat(n)}>`)).toHaveLength(8 * n + 4);
  expect(performance.now() - start).toBeLessThan(3000);
}, 60_000);

it("puts what it is given in place of an element", () => {
  expect(dropElement("a<style>x</style>b", "style", " ")).toBe("a b");
});
