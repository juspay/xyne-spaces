// Port of the backend's BlockNote ⇄ Markdown helpers (apps/backend/src/services/canvasService.ts). Keep them in step.
import * as Y from "yjs";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { defaultBlockSpecs, defaultStyleSpecs } from "@blocknote/core";
import { createCanvasServerSchema } from "@xyne/shared/canvas/serverSchema";

export const YSWEET_XML_FRAGMENT = "document-store";

type LooseInline = { type?: string; text?: string; content?: unknown; props?: Record<string, unknown>; styles?: unknown };
export type LooseBlock = {
  id?: string;
  type?: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: LooseBlock[];
};

// BlockNote's schema generics do not type-check under exactOptionalPropertyTypes, so the editors are
// used through this narrow view. Blocks are plain JSON here, as in the backend.
interface ServerEditor {
  yDocToBlocks(doc: Y.Doc, fragmentName: string): unknown[];
  blocksToYXmlFragment(blocks: unknown[], fragment: Y.XmlFragment): void;
  blocksToMarkdownLossy(blocks: unknown[]): Promise<string>;
  tryParseMarkdownToBlocks(markdown: string): Promise<unknown[]>;
}
const createEditor = (options?: object): ServerEditor =>
  (ServerBlockNoteEditor.create as (o?: object) => unknown)(options) as ServerEditor;

let yjsEditor: ServerEditor | undefined;
const getYjsEditor = (): ServerEditor => (yjsEditor ??= createEditor({ schema: createCanvasServerSchema() }));

export const yDocToBlocks = (doc: Y.Doc): LooseBlock[] =>
  getYjsEditor().yDocToBlocks(doc, YSWEET_XML_FRAGMENT) as LooseBlock[];

/** Replaces the whole fragment in one transaction, as the backend's replaceBlocksDiff. */
export function replaceDocBlocks(doc: Y.Doc, blocks: LooseBlock[]): void {
  const fragment = doc.getXmlFragment(YSWEET_XML_FRAGMENT);
  doc.transact(() => {
    fragment.delete(0, fragment.length);
    getYjsEditor().blocksToYXmlFragment(blocks, fragment);
  });
}

// ── Markdown side: default-schema editor, one call at a time ──

let mdEditor: ServerEditor | undefined;
let queue: Promise<unknown> = Promise.resolve();
function withMarkdownEditor<T>(fn: (editor: ServerEditor) => Promise<T>): Promise<T> {
  const run = queue.then(() => fn((mdEditor ??= createEditor())));
  queue = run.then(() => undefined, () => undefined);
  return run;
}

const CUSTOM_INLINE_TYPES = new Set(["mention", "citation", "math"]);

function plainInlineToString(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && typeof (part as LooseInline).text === "string" ? (part as LooseInline).text : ""))
    .join("");
}

function customInlineToText(inline: LooseInline): string {
  if (inline.type === "citation") return "";
  if (inline.type === "math") return `$${plainInlineToString(inline.content)}$`;
  const props = inline.props || {};
  const groupId = props["groupId"] as string | undefined;
  const groupName = props["groupName"] as string | undefined;
  const username = props["username"] as string | undefined;
  return `@${groupId && groupName ? groupName : username || "mention"}`;
}

const DEFAULT_STYLE_NAMES: ReadonlySet<string> = new Set(Object.keys(defaultStyleSpecs));
const knownStylesOnly = (styles: unknown): unknown =>
  !styles || typeof styles !== "object"
    ? styles
    : Object.fromEntries(Object.entries(styles).filter(([name]) => DEFAULT_STYLE_NAMES.has(name)));

function normalizeInlineContent(content: unknown): unknown {
  if (Array.isArray(content)) return content.map(normalizeInlineContent);
  if (!content || typeof content !== "object") return content;
  const inline = content as LooseInline;
  if (inline.type && CUSTOM_INLINE_TYPES.has(inline.type)) {
    return { type: "text", text: customInlineToText(inline), styles: {} };
  }
  return Object.fromEntries(
    Object.entries(content).map(([key, value]) =>
      key === "styles" ? [key, knownStylesOnly(value)] : [key, normalizeInlineContent(value)],
    ),
  );
}

const DEFAULT_BLOCK_TYPES: ReadonlySet<string> = new Set(Object.keys(defaultBlockSpecs));
const REWRITTEN_DEFAULT_TYPES: ReadonlySet<string> = new Set(["video", "audio", "file"]);

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const htmlBlock = (html: string): LooseBlock => ({ type: "paragraph", content: [{ type: "text", text: html, styles: {} }] });
const fenceBlock = (language: string, text: string): LooseBlock => ({
  type: "codeBlock",
  props: { language },
  content: [{ type: "text", text, styles: {} }],
});

function fenceFields(block: LooseBlock): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of plainInlineToString(block.content).split("\n")) {
    const match = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (match?.[1] && match[2] !== undefined) fields[match[1]] = match[2].trim();
  }
  return fields;
}

interface ExcalidrawTextElement { type?: string; text?: string; originalText?: string; isDeleted?: boolean; x?: number; y?: number }

function whiteboardLabels(data: unknown): string[] {
  let scene: unknown;
  try {
    scene = typeof data === "string" ? JSON.parse(data) : data;
  } catch {
    return [];
  }
  const elements = (scene as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(elements)) return [];
  const isText = (e: unknown): e is ExcalidrawTextElement =>
    typeof e === "object" && e !== null && (e as ExcalidrawTextElement).type === "text" && !(e as ExcalidrawTextElement).isDeleted;
  const labels = elements
    .filter(isText)
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0))
    .map((e) => (e.originalText ?? e.text ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return [...new Set(labels)];
}

function customBlockToDefault(block: LooseBlock): LooseBlock | null {
  if (block.type === "diagram") return { ...block, type: "codeBlock", props: { language: "mermaid" } };
  if (block.type === "mathBlock") return { ...block, type: "codeBlock", props: { language: "latex" } };
  if (block.type === "whiteboard") {
    const labels = whiteboardLabels(block.props?.["data"]);
    const lines = [`id: ${block.id ?? ""}`, `title: ${String(block.props?.["title"] ?? "Untitled Whiteboard")}`];
    if (labels.length > 0) lines.push(`labels: ${labels.join(", ")}`);
    return fenceBlock("whiteboard", lines.join("\n"));
  }
  if (block.type === "embed") {
    const url = String(block.props?.["url"] ?? "");
    return url ? fenceBlock("embed", `url: ${url}`) : null;
  }
  if (block.type === "video" || block.type === "audio" || block.type === "file") {
    const attachment = String(block.props?.["url"] ?? "");
    if (!attachment) return null;
    const lines = [`attachment: ${attachment}`];
    const name = String(block.props?.["name"] ?? "");
    if (name) lines.push(`name: ${name}`);
    const caption = String(block.props?.["caption"] ?? "");
    if (caption) lines.push(`caption: ${caption}`);
    return fenceBlock(block.type, lines.join("\n"));
  }
  return null;
}

function normalizeBlocksForMarkdown(blocks: LooseBlock[]): LooseBlock[] {
  return blocks.flatMap((block) => {
    if (block.type === "citation") return [];
    const isToggleHeading = block.type === "heading" && block.props?.["isToggleable"] === true;
    if (block.type === "toggleListItem" || isToggleHeading) {
      const text = escapeHtml(plainInlineToString(block.content));
      const level = Number(block.props?.["level"] ?? 1);
      const summary = isToggleHeading ? `<h${level}>${text}</h${level}>` : text;
      const children = Array.isArray(block.children) ? normalizeBlocksForMarkdown(block.children) : [];
      return [htmlBlock(`<details><summary>${summary}</summary>`), ...children, htmlBlock("</details>")];
    }
    const needsRewrite =
      Boolean(block.type) && (REWRITTEN_DEFAULT_TYPES.has(block.type as string) || !DEFAULT_BLOCK_TYPES.has(block.type as string));
    const supported = needsRewrite ? customBlockToDefault(block) : block;
    if (!supported) return [];
    const next: LooseBlock = { ...supported };
    if (supported.content !== undefined) next.content = normalizeInlineContent(supported.content);
    if (Array.isArray(block.children) && block.children.length > 0) next.children = normalizeBlocksForMarkdown(block.children);
    return [next];
  });
}

export function blocksToMarkdown(blocks: LooseBlock[]): Promise<string> {
  const normalized = normalizeBlocksForMarkdown(blocks);
  return withMarkdownEditor((editor) => editor.blocksToMarkdownLossy(normalized));
}

const PLAIN_CONTENT_TYPES = new Set(["codeBlock", "diagram", "mathBlock"]);
const INLINE_MATH = /\$(?!\s)([^$\n]*[^$\n\s])\$/g;
const MATHEMATICAL_CHARACTER = /[a-zA-Z\\^_{}=+*/<>]/;

function restoreInlineMath(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return content.flatMap((part): LooseInline[] => {
    const node = part as LooseInline;
    if (node?.type !== "text" || typeof node.text !== "string" || !node.text.includes("$")) return [node];
    const parts: LooseInline[] = [];
    let cursor = 0;
    for (const match of node.text.matchAll(INLINE_MATH)) {
      const latex = match[1];
      if (latex === undefined || !MATHEMATICAL_CHARACTER.test(latex)) continue;
      const start = match.index ?? 0;
      if (start > cursor) parts.push({ ...node, text: node.text.slice(cursor, start) });
      parts.push({ type: "math", content: [{ type: "text", text: latex, styles: {} }] });
      cursor = start + match[0].length;
    }
    if (parts.length === 0) return [node];
    if (cursor < node.text.length) parts.push({ ...node, text: node.text.slice(cursor) });
    return parts;
  });
}

function restoreCustomBlocks(blocks: LooseBlock[], existing: LooseBlock[]): LooseBlock[] {
  const whiteboards = existing.filter((block) => block.type === "whiteboard");
  const restored = new Set<LooseBlock>();
  const takeWhiteboard = (id: string): LooseBlock | undefined => {
    const board = whiteboards.find((b) => b.id === id && !restored.has(b)) ?? whiteboards.find((b) => !restored.has(b));
    if (board) restored.add(board);
    return board;
  };
  const sourceOf = (block: LooseBlock): string =>
    (Array.isArray(block.content) ? block.content : [])
      .map((part) => (typeof (part as LooseInline)?.text === "string" ? (part as LooseInline).text : ""))
      .join("")
      .trim();
  const takeSourceBlock = (type: string, source: string): LooseBlock | undefined => {
    const match = existing.find((b) => b.type === type && !restored.has(b) && sourceOf(b) === source);
    if (match) restored.add(match);
    return match;
  };

  const walk = (level: LooseBlock[]): LooseBlock[] =>
    level.flatMap((block) => {
      const next: LooseBlock = { ...block };
      if (Array.isArray(block.children) && block.children.length > 0) next.children = walk(block.children);
      if (block.type !== undefined && !PLAIN_CONTENT_TYPES.has(block.type)) next.content = restoreInlineMath(block.content);
      if (block.type !== "codeBlock") return [next];

      const language = String(block.props?.["language"] ?? "").toLowerCase();
      if (language === "mermaid" || language === "latex") {
        const type = language === "mermaid" ? "diagram" : "mathBlock";
        return takeSourceBlock(type, sourceOf(block)) ? [{ ...next, type, props: {} }] : [next];
      }
      const fields = fenceFields(block);
      if (language === "whiteboard" && fields["id"] !== undefined) {
        const board = takeWhiteboard(fields["id"]);
        return board ? [board] : [];
      }
      if (language === "embed" && fields["url"] !== undefined) {
        return fields["url"] ? [{ type: "embed", props: { url: fields["url"] } }] : [];
      }
      if ((language === "video" || language === "audio" || language === "file") && fields["attachment"] !== undefined) {
        if (!fields["attachment"]) return [];
        return [{
          type: language,
          props: {
            url: fields["attachment"],
            ...(fields["name"] ? { name: fields["name"] } : {}),
            ...(fields["caption"] ? { caption: fields["caption"] } : {}),
          },
        }];
      }
      return [next];
    });

  return [...walk(blocks), ...whiteboards.filter((board) => !restored.has(board))];
}

export async function markdownToBlocks(markdown: string, existing: LooseBlock[]): Promise<LooseBlock[]> {
  const parsed = await withMarkdownEditor((editor) => editor.tryParseMarkdownToBlocks(markdown));
  return JSON.parse(JSON.stringify(restoreCustomBlocks(parsed as LooseBlock[], existing))) as LooseBlock[];
}
