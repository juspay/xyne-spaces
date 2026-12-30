import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachmentViewerActor,
  registerAttachmentOpenRouter,
  type AttachmentRef,
} from '../attachmentViewerMachine';

vi.mock('../../services/clients/fileFetchService', () => ({
  fetchFile: vi.fn(() => new Promise(() => undefined)),
}));

const files: AttachmentRef[] = [
  {
    attachmentId: 'a',
    fileName: 'a.png',
    fileUrl: '/attachments/a/download',
    mimeType: 'image/png',
    fileSize: 1,
  },
  {
    attachmentId: 'b',
    fileName: 'b.pdf',
    fileUrl: '/attachments/b/download',
    mimeType: 'application/pdf',
    fileSize: 2,
    sharedByAgent: true,
  },
];

const cleanups: (() => void)[] = [];

afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup());
  attachmentViewerActor.send({ type: 'CLOSE' });
});

describe('attachment open routers', () => {
  it('lets the newest router that accepts the clicked file take it', () => {
    const older = { accepts: vi.fn(() => true), open: vi.fn() };
    const newer = {
      accepts: vi.fn(
        (list: readonly AttachmentRef[], index: number) => !!list[index]?.sharedByAgent,
      ),
      open: vi.fn(),
    };
    cleanups.push(registerAttachmentOpenRouter(older), registerAttachmentOpenRouter(newer));

    attachmentViewerActor.send({ type: 'OPEN', attachments: files, startIndex: 1 });
    expect(newer.open).toHaveBeenCalledWith(files, 1);
    expect(older.open).not.toHaveBeenCalled();
    expect(attachmentViewerActor.getSnapshot().value).toBe('closed');

    attachmentViewerActor.send({ type: 'OPEN', attachments: files, startIndex: 0 });
    expect(older.open).toHaveBeenCalledWith(files, 0);
    expect(newer.open).toHaveBeenCalledTimes(1);
  });

  it('opens the dialog when no router accepts', () => {
    cleanups.push(registerAttachmentOpenRouter({ accepts: () => false, open: vi.fn() }));
    attachmentViewerActor.send({ type: 'OPEN', attachments: files, startIndex: 1 });
    expect(attachmentViewerActor.getSnapshot().value).not.toBe('closed');
  });

  it('stops asking a router once it is removed', () => {
    const router = { accepts: vi.fn(() => true), open: vi.fn() };
    registerAttachmentOpenRouter(router)();
    attachmentViewerActor.send({ type: 'OPEN', attachments: files, startIndex: 1 });
    expect(router.accepts).not.toHaveBeenCalled();
    expect(attachmentViewerActor.getSnapshot().value).not.toBe('closed');
  });
});
