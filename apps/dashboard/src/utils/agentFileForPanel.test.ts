import { describe, expect, it } from 'vitest';
import type { AttachmentRef } from '../machines/attachmentViewerMachine';
import { agentFileForPanel } from './agentFileForPanel';

function ref(overrides: Partial<AttachmentRef> = {}): AttachmentRef {
  return {
    attachmentId: 'att-1',
    fileName: 'report.pdf',
    fileUrl: '/attachments/att-1/download',
    mimeType: 'application/pdf',
    fileSize: 2048,
    conversationId: 'thread-1',
    sharedByAgent: true,
    ...overrides,
  };
}

describe('agentFileForPanel', () => {
  it('sends an agent file in the open thread to the panel', () => {
    expect(agentFileForPanel([ref()], 0, 'thread-1')).toEqual({
      attachmentId: 'att-1',
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      size: 2048,
    });
  });

  it('keeps the live artifact a lesson file points to', () => {
    const lesson = ref({
      fileName: 'ssrf.html',
      mimeType: 'text/html',
      liveArtifact: { kind: 'LESSON', refId: 'claw-att-1' },
    });
    expect(agentFileForPanel([lesson], 0, 'thread-1')?.liveArtifact).toEqual({
      kind: 'LESSON',
      refId: 'claw-att-1',
    });
  });

  it('looks at the clicked file only', () => {
    const files = [ref({ attachmentId: 'a', sharedByAgent: false }), ref({ attachmentId: 'b' })];
    expect(agentFileForPanel(files, 0, 'thread-1')).toBeNull();
    expect(agentFileForPanel(files, 1, 'thread-1')?.attachmentId).toBe('b');
  });

  it('leaves files people share to the dialog', () => {
    expect(agentFileForPanel([ref({ sharedByAgent: false })], 0, 'thread-1')).toBeNull();
    const { sharedByAgent: _flag, ...unmarked } = ref();
    expect(agentFileForPanel([unmarked], 0, 'thread-1')).toBeNull();
  });

  it('leaves images and videos to the dialog', () => {
    expect(agentFileForPanel([ref({ mimeType: 'image/png' })], 0, 'thread-1')).toBeNull();
    expect(agentFileForPanel([ref({ mimeType: 'video/mp4' })], 0, 'thread-1')).toBeNull();
    expect(
      agentFileForPanel(
        [ref({ mimeType: 'application/octet-stream', fileName: 'photo.HEIC' })],
        0,
        'thread-1',
      ),
    ).toBeNull();
  });

  it('leaves audio to the dialog', () => {
    expect(agentFileForPanel([ref({ mimeType: 'audio/mpeg' })], 0, 'thread-1')).toBeNull();
    expect(
      agentFileForPanel(
        [ref({ mimeType: 'application/octet-stream', fileName: 'note.M4A' })],
        0,
        'thread-1',
      ),
    ).toBeNull();
  });

  it('leaves files from another thread to the dialog', () => {
    expect(agentFileForPanel([ref()], 0, 'thread-2')).toBeNull();
    const { conversationId: _thread, ...channelFile } = ref();
    expect(agentFileForPanel([channelFile], 0, 'thread-1')).toBeNull();
  });

  it('ignores a click past the list', () => {
    expect(agentFileForPanel([ref()], 3, 'thread-1')).toBeNull();
  });
});
