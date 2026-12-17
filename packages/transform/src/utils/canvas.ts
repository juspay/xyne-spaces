import * as Y from 'yjs';
import { defaultBlockSpecs, defaultStyleSpecs } from '@blocknote/core';
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import { createCanvasServerSchema } from './canvasServerSchema.js';

// Canvas content as BlockNote blocks, Yjs docs and markdown: the backend's for a canvas without a key, the compose
// templates' for a keyed one (the encryption service opens it).

export const YSWEET_XML_FRAGMENT = 'document-store';

function createServerEditor() {
  return ServerBlockNoteEditor.create({ schema: createCanvasServerSchema() });
}
type ServerEditor = ReturnType<typeof createServerEditor>;

let sharedServerEditor: ServerEditor | null = null;
/** The canvas schema's editor: what a Yjs doc holds. */
export function getServerEditor(): ServerEditor {
  if (!sharedServerEditor) {
    sharedServerEditor = createServerEditor();
  }
  return sharedServerEditor;
}

type Editor = ReturnType<typeof ServerBlockNoteEditor.create>;

let sharedEditor: Editor | null = null;
let queue: Promise<unknown> = Promise.resolve();

function getEditor(): Editor {
  if (!sharedEditor) {
    sharedEditor = ServerBlockNoteEditor.create();
  }
  return sharedEditor;
}

/** The default schema's editor, for markdown, one call at a time. */
export function withServerEditor<T>(fn: (editor: Editor) => Promise<T>): Promise<T> {
  const run = queue.then(() => fn(getEditor()));
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export function docOf(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  if (state.length > 0) Y.applyUpdate(doc, state);
  return doc;
}

/** The Yjs v1 change that replaces the body of `state` with `blocks`; other shared types (the applied map) stay. */
export function replaceBodyDiff(state: Uint8Array, blocks: readonly unknown[]): Uint8Array {
  const doc = docOf(state);
  const sv = Y.encodeStateVector(doc);
  const fragment = doc.getXmlFragment(YSWEET_XML_FRAGMENT);
  doc.transact(() => {
    fragment.delete(0, fragment.length);
    // [] would leave an empty <blockgroup>: a new canvas's doc stays empty, so the copy fill can write it.
    if (blocks.length > 0) getServerEditor().blocksToYXmlFragment(blocks as never, fragment);
  });
  // a diff, so Enc remaps only this write's client ids.
  return Y.encodeStateAsUpdate(doc, sv);
}

/** Items the state vector covers that are still alive: the pre-migration (plaintext) items. Same as the browser's. */
export function liveItemsBelow(doc: Y.Doc, sv: Uint8Array): Y.Item[] {
  const below = Y.decodeStateVector(sv);
  const live: Y.Item[] = [];
  doc.store.clients.forEach((structs, client) => {
    const end = below.get(client) ?? 0;
    for (const s of structs) {
      if (s.id.clock >= end) break;
      if (s instanceof Y.Item && !s.deleted) live.push(s);
    }
  });
  return live;
}

/**
 * M1: fresh items for the whole doc `state` (a copy of its body, or `blocks`) and every older item deleted, in one
 * transaction: Yjs items are immutable, so a copy is the only way to new ones.
 */
export function rebuildDocDiff(state: Uint8Array, blocks?: readonly unknown[]): Uint8Array {
  const doc = docOf(state);
  const sv = Y.encodeStateVector(doc);
  doc.transact(tr => {
    const fragment = doc.getXmlFragment(YSWEET_XML_FRAGMENT);
    const fresh = blocks ? null : (fragment.toArray().map(node => node.clone()) as (Y.XmlElement | Y.XmlText)[]);
    fragment.delete(0, fragment.length);
    if (fresh) fragment.insert(0, fresh);
    else getServerEditor().blocksToYXmlFragment(blocks as never, fragment);
    for (const item of liveItemsBelow(doc, sv)) item.delete(tr);
  });
  return Y.encodeStateAsUpdate(doc, sv);
}

type LooseInline = {
  type?: string;
  text?: string;
  content?: unknown;
  props?: Record<string, unknown>;
  styles?: unknown;
};
type LooseBlock = {
  id?: string;
  type?: string;
  props?: Record<string, unknown>;
  content?: unknown;
  children?: LooseBlock[];
};

// ServerBlockNoteEditor.create() only knows the default schema, so custom inline
// nodes must be rewritten before Markdown export.
const CUSTOM_INLINE_TYPES = new Set(['mention', 'citation', 'math']);

// Render a custom inline node as plain text, mirroring the frontend display
// logic (CanvasMentionSpec: prefer the group name for group mentions, otherwise
// the username).
/** Plain inline content is either the string itself or text nodes holding it. */
function plainInlineToString(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part =>
      part && typeof part === 'object' && typeof (part as LooseInline).text === 'string'
        ? (part as LooseInline).text
        : '',
    )
    .join('');
}

function customInlineToText(inline: LooseInline): string {
  // Citation chips are annotations that point at a transcript segment; in a
  // plain-text/markdown export (or Vespa index text) they carry no useful prose
  // — the cited words already live in the transcript — so drop them to empty.
  if (inline.type === 'citation') return '';
  // Inline math keeps its LaTeX as plain content, so $…$ is the same formula.
  if (inline.type === 'math') return `$${plainInlineToString(inline.content)}$`;
  const props = inline.props || {};
  const groupId = props['groupId'] as string | undefined;
  const groupName = props['groupName'] as string | undefined;
  const username = props['username'] as string | undefined;
  const name = groupId && groupName ? groupName : username || 'mention';
  return `@${name}`;
}

const DEFAULT_STYLE_NAMES: ReadonlySet<string> = new Set(Object.keys(defaultStyleSpecs));

/**
 * Drop styles the markdown editor has no spec for.
 *
 * Commenting on canvas text applies a `canvasCommentThread` style. The Yjs
 * schema knows it, but the editor that writes markdown is built from the
 * defaults alone, so leaving it on a text node throws and the whole canvas
 * fails to read. Markdown could not carry the annotation anyway.
 */
function knownStylesOnly(styles: unknown): unknown {
  if (!styles || typeof styles !== 'object') return styles;
  return Object.fromEntries(
    Object.entries(styles).filter(([name]) => DEFAULT_STYLE_NAMES.has(name)),
  );
}

function normalizeInlineContent(content: unknown): unknown {
  if (Array.isArray(content)) {
    return content.map(normalizeInlineContent);
  }

  if (!content || typeof content !== 'object') {
    return content;
  }

  const inline = content as LooseInline;
  if (inline.type && CUSTOM_INLINE_TYPES.has(inline.type)) {
    return { type: 'text', text: customInlineToText(inline), styles: {} };
  }

  return Object.fromEntries(
    Object.entries(content).map(([key, value]) =>
      key === 'styles' ? [key, knownStylesOnly(value)] : [key, normalizeInlineContent(value)],
    ),
  );
}

const DEFAULT_BLOCK_TYPES: ReadonlySet<string> = new Set(Object.keys(defaultBlockSpecs));

// Default types that still need rewriting: BlockNote serialises a video with
// image syntax and audio as raw HTML, so both are rewritten despite being known.
const REWRITTEN_DEFAULT_TYPES: ReadonlySet<string> = new Set(['video', 'audio', 'file']);

/**
 * A canvas block the server schema has no spec for, rendered as one it does.
 *
 * blocksToMarkdownLossy looks the spec up by block type, so an unmapped type
 * throws on its propSchema and the whole canvas fails to convert — every block
 * lost for the sake of the one that could not be rendered. Returning null drops
 * just that block.
 */
function customBlockToDefault(block: LooseBlock): LooseBlock | null {
  // Diagram and math hold their source as plain content, so a fenced code block
  // is the same text under a language tag.
  if (block.type === 'diagram') {
    return { ...block, type: 'codeBlock', props: { language: 'mermaid' } };
  }
  if (block.type === 'mathBlock') {
    return { ...block, type: 'codeBlock', props: { language: 'latex' } };
  }
  // Whiteboard and embed cannot be drawn from markdown, so they go out as a
  // fence the write side recognises: the whiteboard's id lets restoreCustomBlocks
  // put the original block back rather than lose the drawing, and the labels are
  // what a reader can know about it.
  if (block.type === 'whiteboard') {
    const title = String(block.props?.['title'] ?? 'Untitled Whiteboard');
    const labels = whiteboardLabels(block.props?.['data']);
    const lines = [`id: ${block.id ?? ''}`, `title: ${title}`];
    if (labels.length > 0) lines.push(`labels: ${labels.join(', ')}`);
    return fenceBlock('whiteboard', lines.join('\n'));
  }
  if (block.type === 'embed') {
    const url = String(block.props?.['url'] ?? '');
    return url ? fenceBlock('embed', `url: ${url}`) : null;
  }
  // BlockNote renders a video with image syntax, audio as raw <audio> HTML and a
  // file as a bare link, so a reader cannot tell a clip from a picture and an edit
  // turns one into the other — or into a paragraph. A fence names the kind
  // outright and carries the attachment id back.
  if (block.type === 'video' || block.type === 'audio' || block.type === 'file') {
    const attachment = String(block.props?.['url'] ?? '');
    if (!attachment) return null;
    const lines = [`attachment: ${attachment}`];
    const name = String(block.props?.['name'] ?? '');
    if (name) lines.push(`name: ${name}`);
    const caption = String(block.props?.['caption'] ?? '');
    if (caption) lines.push(`caption: ${caption}`);
    return fenceBlock(block.type, lines.join('\n'));
  }
  return null;
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A paragraph whose text is emitted verbatim, so raw HTML survives serialization. */
const htmlBlock = (html: string): LooseBlock => ({
  type: 'paragraph',
  content: [{ type: 'text', text: html, styles: {} }],
});

const fenceBlock = (language: string, text: string): LooseBlock => ({
  type: 'codeBlock',
  props: { language },
  content: [{ type: 'text', text, styles: {} }],
});

/** The `key: value` lines of a fence written by customBlockToDefault. */
function fenceFields(block: LooseBlock): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of plainInlineToString(block.content).split('\n')) {
    const match = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (match?.[1] && match[2] !== undefined) fields[match[1]] = match[2].trim();
  }
  return fields;
}

interface ExcalidrawTextElement {
  type?: string;
  text?: string;
  originalText?: string;
  isDeleted?: boolean;
  x?: number;
  y?: number;
}

/**
 * The text on a whiteboard, in reading order.
 *
 * `data` is an Excalidraw scene; its text elements are both the free labels
 * and the text bound inside shapes, so together they are what the board says.
 */
function whiteboardLabels(data: unknown): string[] {
  let scene: unknown;
  try {
    scene = typeof data === 'string' ? JSON.parse(data) : data;
  } catch {
    return [];
  }
  const elements = (scene as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(elements)) return [];

  const isText = (element: unknown): element is ExcalidrawTextElement =>
    typeof element === 'object' &&
    element !== null &&
    (element as ExcalidrawTextElement).type === 'text' &&
    !(element as ExcalidrawTextElement).isDeleted;

  const labels = elements
    .filter(isText)
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0))
    .map(element => (element.originalText ?? element.text ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return [...new Set(labels)];
}

/**
 * The inverse of customBlockToDefault, for markdown coming back in.
 *
 * The server parses with the default schema, so a fence can only become a
 * codeBlock. The canvas renders a mermaid codeBlock through a view-only viewer
 * whose editable source sits in a hidden <pre>, while a diagram block draws the
 * same picture and opens its source on click — so the agent's diagrams are only
 * editable if they come back as diagram blocks.
 */
// Blocks whose content is literal source text, where a $ is just a dollar sign.
const PLAIN_CONTENT_TYPES = new Set(['codeBlock', 'diagram', 'mathBlock']);

// customInlineToText writes inline math back as $…$, but nothing turned that
// into a math node again — so an agent that read a canvas and wrote it back
// flattened every inline formula to literal text. Rejecting a $…$ that opens or
// closes on whitespace or spans a line keeps most prices out of it.
const INLINE_MATH = /\$(?!\s)([^$\n]*[^$\n\s])\$/g;

// What is between the dollars has to contain something only mathematics uses.
// Requiring that, rather than rejecting things that look like numbers, is what
// keeps a price *range* out: "$100-$200" leaves "100-" between the dollars,
// which a numeric test lets through and this does not. A formula of digits and
// a minus sign alone ("$1-2$") is given up in exchange, and stays as text.
const MATHEMATICAL_CHARACTER = /[a-zA-Z\\^_{}=+*/<>]/;

function restoreInlineMath(content: unknown): unknown {
  if (!Array.isArray(content)) return content;

  return content.flatMap((part): LooseInline[] => {
    const node = part as LooseInline;
    if (node?.type !== 'text' || typeof node.text !== 'string' || !node.text.includes('$')) {
      return [node];
    }

    const parts: LooseInline[] = [];
    let cursor = 0;
    for (const match of node.text.matchAll(INLINE_MATH)) {
      const latex = match[1];
      if (latex === undefined || !MATHEMATICAL_CHARACTER.test(latex)) continue;
      const start = match.index ?? 0;
      if (start > cursor) {
        parts.push({ ...node, text: node.text.slice(cursor, start) });
      }
      parts.push({ type: 'math', content: [{ type: 'text', text: latex, styles: {} }] });
      cursor = start + match[0].length;
    }

    if (parts.length === 0) return [node];
    if (cursor < node.text.length) parts.push({ ...node, text: node.text.slice(cursor) });
    return parts;
  });
}

export function restoreCustomBlocks(blocks: LooseBlock[], existing: LooseBlock[] = []): LooseBlock[] {
  // A whiteboard is only ever restored from the document being edited: the
  // markdown carries its id and labels, never the drawing.
  const whiteboards = existing.filter(block => block.type === 'whiteboard');
  const restored = new Set<LooseBlock>();
  const takeWhiteboard = (id: string): LooseBlock | undefined => {
    const byId = whiteboards.find(board => board.id === id && !restored.has(board));
    const board = byId ?? whiteboards.find(candidate => !restored.has(candidate));
    if (board) restored.add(board);
    return board;
  };

  // A diagram and an equation go out as a plain ```mermaid / ```latex fence,
  // which is exactly what a person types when they want a code block. Coming
  // back, the two are told apart by whether the canvas actually holds one with
  // this source: an agent editing round the diagram keeps its block, and a
  // fence nobody had before stays the code block it was written as. Both render
  // the same diagram either way — that is what makes this safe.
  const sourceOf = (block: LooseBlock): string =>
    (Array.isArray(block.content) ? block.content : [])
      .map(part => {
        const node = part as LooseInline;
        return typeof node?.text === 'string' ? node.text : '';
      })
      .join('')
      .trim();

  const takeSourceBlock = (type: string, source: string): LooseBlock | undefined => {
    const match = existing.find(
      block => block.type === type && !restored.has(block) && sourceOf(block) === source
    );
    if (match) restored.add(match);
    return match;
  };

  const walk = (level: LooseBlock[]): LooseBlock[] =>
    level.flatMap(block => {
      const next: LooseBlock = { ...block };

      if (Array.isArray(block.children) && block.children.length > 0) {
        next.children = walk(block.children);
      }

      if (block.type !== undefined && !PLAIN_CONTENT_TYPES.has(block.type)) {
        next.content = restoreInlineMath(block.content);
      }

      if (block.type !== 'codeBlock') return [next];

      const language = String(block.props?.['language'] ?? '').toLowerCase();
      if (language === 'mermaid' || language === 'latex') {
        const type = language === 'mermaid' ? 'diagram' : 'mathBlock';
        return takeSourceBlock(type, sourceOf(block))
          ? [{ ...next, type, props: {} }]
          : [next];
      }
      // Only a fence customBlockToDefault wrote carries these fields. One a
      // person typed does not, and is left alone as the code block it is.
      const fields = fenceFields(block);
      if (language === 'whiteboard' && fields['id'] !== undefined) {
        const board = takeWhiteboard(fields['id']);
        return board ? [board] : [];
      }
      if (language === 'embed' && fields['url'] !== undefined) {
        return fields['url'] ? [{ type: 'embed', props: { url: fields['url'] } }] : [];
      }
      if (
        (language === 'video' || language === 'audio' || language === 'file') &&
        fields['attachment'] !== undefined
      ) {
        if (!fields['attachment']) return [];
        return [
          {
            type: language,
            props: {
              url: fields['attachment'],
              ...(fields['name'] ? { name: fields['name'] } : {}),
              ...(fields['caption'] ? { caption: fields['caption'] } : {}),
            },
          },
        ];
      }

      return [next];
    });

  const result = walk(blocks);
  // A drawing the markdown no longer mentions is kept rather than deleted: the
  // writer never saw its content, so it cannot have meant to remove it. Only
  // whiteboards — a diagram or equation the markdown drops really was dropped,
  // since its source was there to be read.
  return [...result, ...whiteboards.filter(board => !restored.has(board))];
}

// Remove citation blocks and replace custom inline nodes before serialization.
function normalizeBlocksForMarkdown(blocks: LooseBlock[]): LooseBlock[] {
  return blocks.flatMap(block => {
    if (block.type === 'citation') return [];

    // Markdown has no toggle, and a bare list item comes back as a plain bullet
    // while a toggleable heading loses both its arrow and its nesting. BlockNote
    // parses <details> back into a toggle with its children intact — and into a
    // toggleable heading when the summary holds an <hN> — so that is what both
    // are written as.
    const isToggleHeading = block.type === 'heading' && block.props?.['isToggleable'] === true;
    if (block.type === 'toggleListItem' || isToggleHeading) {
      const text = escapeHtml(plainInlineToString(block.content));
      const level = Number(block.props?.['level'] ?? 1);
      const summary = isToggleHeading ? `<h${level}>${text}</h${level}>` : text;
      const children = Array.isArray(block.children)
        ? normalizeBlocksForMarkdown(block.children)
        : [];
      return [
        htmlBlock(`<details><summary>${summary}</summary>`),
        ...children,
        htmlBlock('</details>'),
      ];
    }

    const needsRewrite =
      Boolean(block.type) &&
      (REWRITTEN_DEFAULT_TYPES.has(block.type as string) ||
        !DEFAULT_BLOCK_TYPES.has(block.type as string));
    const supported = needsRewrite ? customBlockToDefault(block) : block;
    if (!supported) return [];

    const next: LooseBlock = { ...supported };

    if (supported.content !== undefined) {
      next.content = normalizeInlineContent(supported.content);
    }

    if (Array.isArray(block.children) && block.children.length > 0) {
      next.children = normalizeBlocksForMarkdown(block.children);
    }

    return [next];
  });
}

/** Blocks → markdown. Custom blocks and inline nodes are rewritten first: the default schema would throw on them. */
export function blocksToMarkdown(blocks: readonly unknown[]): Promise<string> {
  const normalized = normalizeBlocksForMarkdown((blocks as LooseBlock[]) || []);
  return withServerEditor(editor => editor.blocksToMarkdownLossy(normalized as never));
}
