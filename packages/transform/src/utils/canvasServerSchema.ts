import {
  BlockNoteSchema,
  createBlockSpec,
  createInlineContentSpec,
  createStyleSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from '@blocknote/core';
import { mentionServerSpec, whiteboardServerSpec } from 'blocknote-layout-server-utils';

// Server BlockNote schema for the canvas. A type missing here is dropped reading out of Y-Sweet and
// throws going in. Configs MUST match the dashboard specs; the renders are never called on the Yjs path.

function serverDocument(specName: string): Document {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc) {
    throw new Error(
      `${specName}.render requires a \`document\` (e.g. via JSDOM). Set \`globalThis.document\` before rendering on the server.`,
    );
  }
  return doc;
}

function renderSourceBlock(type: string): { dom: HTMLElement; contentDOM: HTMLElement } {
  const doc = serverDocument(`${type}ServerSpec`);
  const dom = doc.createElement('pre');
  dom.setAttribute('data-block-type', type);
  const contentDOM = doc.createElement('code');
  dom.appendChild(contentDOM);
  return { dom, contentDOM };
}

const diagramServerSpec = createBlockSpec(
  { type: 'diagram', propSchema: {}, content: 'plain' },
  { render: () => renderSourceBlock('diagram') },
)();

const mathBlockServerSpec = createBlockSpec(
  { type: 'mathBlock', propSchema: {}, content: 'plain' },
  { render: () => renderSourceBlock('mathBlock') },
)();

const embedServerSpec = createBlockSpec(
  { type: 'embed', propSchema: { url: { default: '' } }, content: 'none' },
  {
    render: block => {
      const dom = serverDocument('embedServerSpec').createElement('div');
      dom.setAttribute('data-block-type', 'embed');
      dom.textContent = String(block.props.url ?? '');
      return { dom };
    },
  },
)();

const mathInlineServerSpec = createInlineContentSpec(
  { type: 'math', propSchema: {}, content: 'plain' },
  {
    render: () => {
      const doc = serverDocument('mathInlineServerSpec');
      const dom = doc.createElement('span');
      dom.setAttribute('data-inline-content-type', 'math');
      const contentDOM = doc.createElement('span');
      dom.appendChild(contentDOM);
      return { dom, contentDOM };
    },
  },
);

/** call-summary citation chips. */
const citationServerSpec = createInlineContentSpec(
  {
    type: 'citation',
    propSchema: {
      callId: { default: '' },
      segment: { default: '' },
      timestamp: { default: '' },
      speaker: { default: '' },
      speakerId: { default: '' },
      snippet: { default: '' },
      segments: { default: '' },
    },
    content: 'none',
  },
  {
    render: inline => {
      const el = serverDocument('citationServerSpec').createElement('sup');
      el.setAttribute('data-inline-content-type', 'citation');
      el.textContent = `[${inline.props.segment}]`;
      return { dom: el };
    },
  },
);

const markStyle = (type: string, attr: string, runsBefore?: string[]) =>
  createStyleSpec(
    { type, propSchema: 'string' },
    {
      render: () => {
        const span = (globalThis as { document?: Document }).document?.createElement('span') ?? {};
        return { dom: span, contentDOM: span } as never;
      },
      parse: element =>
        (element as unknown as { getAttribute?: (name: string) => string | null }).getAttribute?.(attr) ??
        undefined,
      ...(runsBefore ? { runsBefore } : {}),
    },
  );

export function createCanvasServerSchema() {
  return BlockNoteSchema.create({
    blockSpecs: {
      ...defaultBlockSpecs,
      whiteboard: whiteboardServerSpec,
      diagram: diagramServerSpec,
      mathBlock: mathBlockServerSpec,
      embed: embedServerSpec,
    },
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      mention: mentionServerSpec,
      citation: citationServerSpec,
      math: mathInlineServerSpec,
    },
    styleSpecs: {
      ...defaultStyleSpecs,
      canvasCommentThread: markStyle('canvasCommentThread', 'data-canvas-comment-thread-id'),
      canvasTicket: markStyle('canvasTicket', 'data-canvas-ticket-id', [
        'bold',
        'italic',
        'underline',
        'strike',
        'code',
        'textColor',
        'backgroundColor',
        'canvasCommentThread',
      ]),
    },
  });
}
