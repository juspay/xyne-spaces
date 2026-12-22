jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { pickSamTranscriptFields, transformSamTranscriptToVespa } from './vespaSamTranscriptTransformer';

const input = {
  meetCode: 'abc-defg-hij',
  participants: ['a@example.com'],
  platform: 'meet',
  type: 'sales',
  duration: '30m',
  aiAnalysedData: { summary: 'A summary', chapters: [], action_items: [], q_n_a: [] },
  dateTime: '2026-12-01T10:00:00Z',
  merchants: ['m-1'],
};

describe('SAM transcript document from a job', () => {
  it('keeps everything the transformer produces', () => {
    const transformed = transformSamTranscriptToVespa(input as never, 'doc-1');
    const queued = JSON.parse(JSON.stringify(transformed));

    expect(pickSamTranscriptFields('doc-1', queued)).toEqual(queued);
  });

  it('drops fields the transformer does not produce and takes the id it is given', () => {
    const queued = {
      ...JSON.parse(JSON.stringify(transformSamTranscriptToVespa(input as never, 'doc-1'))),
      docId: 'doc-2',
      docType: 'ticket',
      workspaceId: 'ws-9',
      orgId: 'org-9',
      permissions: ['u-1'],
    };

    const doc = pickSamTranscriptFields('doc-1', queued);
    expect(doc.docId).toBe('doc-1');
    expect(doc.docType).toBe('sam_transcript');
    expect(doc).not.toHaveProperty('workspaceId');
    expect(doc).not.toHaveProperty('orgId');
    expect(doc).not.toHaveProperty('permissions');
  });
});
