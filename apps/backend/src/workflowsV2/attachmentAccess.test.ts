/**
 * Who may open or use a workflow file (WFA-18): the rules, and the guard every package route
 * Spaces serves runs through.
 */
import type { RouteDefinition, RouteRequest } from '@xyne/workflow-sdk';
import type { XyneCtx } from './types';

type Row = { handle: string; workspaceId: string; uploadedByUserId: string | null; workflowIds: string[]; executionIds: string[] };
const rows = new Map<string, Row>();
const recorded: unknown[] = [];
const links: Array<{ handles: readonly string[]; link: unknown }> = [];
const copies: Array<[string, string]> = [];

jest.mock('./attachmentRecords', () => ({
  getAttachmentRecord: jest.fn(async (handle: string) => rows.get(handle) ?? null),
  recordAttachments: jest.fn(async (r: unknown[]) => void recorded.push(...r)),
  linkAttachments: jest.fn(async (handles: readonly string[], link: unknown) => void links.push({ handles, link })),
  copyRunLinks: jest.fn(async (from: string, to: string) => void copies.push([from, to])),
}));
jest.mock('./adapters/storage', () => ({
  workspaceOfHandle: (handle: string) => /^workflows\/attachments\/([^/]+)\//.exec(handle)?.[1],
}));
jest.mock('./utils', () => ({ attrsOf: (a: unknown) => a }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

/** Workflows and runs, and what each user may do on them. */
const workflows: Record<string, { id: string; attributes: { workspaceId: string } }> = {
  wfA: { id: 'wfA', attributes: { workspaceId: 'ws1' } },
  wfB: { id: 'wfB', attributes: { workspaceId: 'ws1' } },
};
const executions: Record<string, { id: string; workflowId: string }> = {
  ex1: { id: 'ex1', workflowId: 'wfA' },
  ex2: { id: 'ex2', workflowId: 'wfB' },
};
/** userId -> workflow ids they can read (and so its runs). */
const readable: Record<string, string[]> = { alice: ['wfA'], bob: ['wfB'] };

jest.mock('./runtime', () => ({
  persistence: {
    getWorkflow: async (id: string) => workflows[id] ?? null,
    getExecution: async (id: string) => executions[id] ?? null,
    getTriggerDraft: async (_f: unknown, id: string) =>
      id === 'd1' ? { data: { doc: { name: 'x', mimeType: 'a/b', handle: 'workflows/attachments/ws1/bob-file' } } } : null,
  },
}));
jest.mock('./authorizer', () => ({
  XyneWorkflowAuthorizer: class {
    async permissions(ctx: { userId: string }, ref: { type: string; id: string; record: { workflowId?: string } }) {
      const [actions] = await this.permissionsBatch(ctx, [ref]);
      return actions;
    }
    async permissionsBatch(ctx: { userId: string }, refs: Array<{ type: string; id: string; record: { workflowId?: string } }>) {
      return refs.map((ref) => {
        const workflowId = ref.type === 'workflow' ? ref.id : ref.record.workflowId!;
        if (!(readable[ctx.userId] ?? []).includes(workflowId)) return [];
        return ref.type === 'workflow' ? ['workflow:read'] : ['execution:read'];
      });
    }
  },
}));

import { attachmentHandlesIn, guardAttachments, mayOpenAttachment, mayUseAttachment } from './attachmentAccess';

const ctxOf = (userId: string, workspaceId = 'ws1'): XyneCtx => ({ userId, workspaceId }) as unknown as XyneCtx;
const h = (name: string, ws = 'ws1') => `workflows/attachments/${ws}/${name}`;
const row = (name: string, over: Partial<Row> = {}): void => {
  rows.set(h(name), { handle: h(name), workspaceId: 'ws1', uploadedByUserId: null, workflowIds: [], executionIds: [], ...over });
};
const req = (over: Partial<RouteRequest> = {}): RouteRequest =>
  ({ params: {}, query: {}, body: undefined, headers: {}, ...over }) as RouteRequest;
const routeOf = (method: RouteDefinition<XyneCtx>['method'], path: string, body: unknown = { ok: true }, status = 200) => {
  const handler = jest.fn(async () => ({ status, body }));
  return { route: { method, path, access: 'authenticated', handler } as unknown as RouteDefinition<XyneCtx>, handler };
};

beforeEach(() => {
  rows.clear();
  recorded.length = 0;
  links.length = 0;
  copies.length = 0;
});

describe('mayOpenAttachment', () => {
  it('refuses a file of another workspace', async () => {
    expect(await mayOpenAttachment(h('f', 'ws2'), ctxOf('alice'))).toBe(false);
  });

  it('keeps the workspace check for a file stored before the table (no row)', async () => {
    expect(await mayOpenAttachment(h('old'), ctxOf('alice'))).toBe(true);
  });

  it('lets the uploader open their own upload that nothing uses yet, and no one else', async () => {
    row('mine', { uploadedByUserId: 'alice' });
    expect(await mayOpenAttachment(h('mine'), ctxOf('alice'))).toBe(true);
    expect(await mayOpenAttachment(h('mine'), ctxOf('bob'))).toBe(false);
  });

  it('follows the workflows and runs that use the file', async () => {
    row('a-run', { uploadedByUserId: 'bob', executionIds: ['ex1'] });
    row('b-flow', { uploadedByUserId: 'alice', workflowIds: ['wfB'] });
    expect(await mayOpenAttachment(h('a-run'), ctxOf('alice'))).toBe(true);
    expect(await mayOpenAttachment(h('a-run'), ctxOf('bob'))).toBe(false);
    // once used by a workflow, the uploader keeps it only through that workflow
    expect(await mayOpenAttachment(h('b-flow'), ctxOf('alice'))).toBe(false);
    expect(await mayOpenAttachment(h('b-flow'), ctxOf('bob'))).toBe(true);
  });
});

describe('mayUseAttachment', () => {
  it('lets a webhook name only its own workflow’s files', async () => {
    row('a', { workflowIds: ['wfA'] });
    row('b', { workflowIds: ['wfB'] });
    const caller = { kind: 'workflow', workflowId: 'wfA', workspaceId: 'ws1' } as const;
    expect(await mayUseAttachment(h('a'), caller)).toBe(true);
    expect(await mayUseAttachment(h('b'), caller)).toBe(false);
    expect(await mayUseAttachment(h('a', 'ws2'), caller)).toBe(false);
  });
});

describe('attachmentHandlesIn', () => {
  it('finds workflow file handles at any depth and ignores other strings', () => {
    const body = {
      data: { doc: { handle: h('one') }, list: [{ handle: h('two') }, { handle: 'mem://not-ours' }] },
      handle: h('three'),
      note: h('four'),
    };
    expect(attachmentHandlesIn(body).sort()).toEqual([h('one'), h('three'), h('two')].sort());
  });

  it('refuses a body too large to walk', () => {
    expect(() => attachmentHandlesIn({ list: Array.from({ length: 200_001 }, () => 1) })).toThrow(/too large/);
  });
});

describe('guardAttachments', () => {
  it('records uploads with their uploader', async () => {
    const { route } = routeOf('POST', '/uploads');
    const attachment = { name: 'a.pdf', mimeType: 'application/pdf', handle: h('up'), size: 3 };
    await guardAttachments(route).handler(req({ files: [{ fieldName: 'file', attachment }] }), ctxOf('alice'));
    expect(recorded).toEqual([expect.objectContaining({ handle: h('up'), uploadedByUserId: 'alice', workspaceId: 'ws1' })]);
  });

  it('answers 404 for a download the caller may not open, without calling the package', async () => {
    row('b', { workflowIds: ['wfB'] });
    const { route, handler } = routeOf('GET', '/attachments');
    const res = await guardAttachments(route).handler(req({ query: { ref: h('b') } }), ctxOf('alice'));
    expect(res.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it('refuses a run that names another workflow’s file, before the package runs', async () => {
    row('b', { workflowIds: ['wfB'] });
    const { route, handler } = routeOf('POST', '/workflows/:id/trigger', { executionId: 'exNew' }, 201);
    const res = await guardAttachments(route).handler(
      req({ params: { id: 'wfA' }, body: { doc: { name: 'b', mimeType: 'a/b', handle: h('b') } } }),
      ctxOf('alice'),
    );
    expect(res.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
    expect(links).toEqual([]);
  });

  it('links an allowed file to the workflow before the run and to the run after it', async () => {
    row('mine', { uploadedByUserId: 'alice' });
    const { route } = routeOf('POST', '/workflows/:id/trigger', { executionId: 'exNew' }, 201);
    const res = await guardAttachments(route).handler(
      req({ params: { id: 'wfA' }, body: { doc: { name: 'm', mimeType: 'a/b', handle: h('mine') } } }),
      ctxOf('alice'),
    );
    expect(res.status).toBe(201);
    expect(links).toEqual([
      { handles: [h('mine')], link: { workflowId: 'wfA' } },
      { handles: [h('mine')], link: { workflowId: 'wfA', executionId: 'exNew' } },
    ]);
  });

  it('does not link a file to a workflow the caller cannot read, before the package refuses them', async () => {
    row('mine', { uploadedByUserId: 'alice' });
    const { route } = routeOf('POST', '/workflows/:id/trigger', { error: 'denied' }, 403);
    await guardAttachments(route).handler(
      req({ params: { id: 'wfB' }, body: { doc: { name: 'm', mimeType: 'a/b', handle: h('mine') } } }),
      ctxOf('alice'),
    );
    expect(links).toEqual([]);
  });

  it('checks the files a saved trigger draft carries', async () => {
    row('bob-file', { uploadedByUserId: 'bob', workflowIds: ['wfB'] });
    const { route, handler } = routeOf('POST', '/workflows/:id/trigger-drafts/:draftId/run');
    const res = await guardAttachments(route).handler(req({ params: { id: 'wfA', draftId: 'd1' }, body: {} }), ctxOf('alice'));
    expect(res.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it('gives a rerun its source run’s files', async () => {
    const { route } = routeOf('POST', '/executions/:execId/rerun', { executionId: 'ex9' });
    await guardAttachments(route).handler(req({ params: { execId: 'ex1' }, body: {} }), ctxOf('alice'));
    expect(copies).toEqual([['ex1', 'ex9']]);
  });

  it('lets a webhook (no caller) name only its own workflow’s files, read from the raw body', async () => {
    row('b', { workflowIds: ['wfB'] });
    const { route, handler } = routeOf('POST', '/webhooks/:workflowId');
    (route as { rawBody?: boolean }).rawBody = true;
    const rawBody = new TextEncoder().encode(JSON.stringify({ file: { handle: h('b') } }));
    const res = await guardAttachments(route).handler(req({ params: { workflowId: 'wfA' }, rawBody }), null);
    expect(res.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it('leaves a request with no files alone', async () => {
    const { route, handler } = routeOf('PUT', '/workflows/:id');
    await guardAttachments(route).handler(req({ params: { id: 'wfA' }, body: { name: 'x' } }), ctxOf('alice'));
    expect(handler).toHaveBeenCalled();
    expect(links).toEqual([]);
  });
});
