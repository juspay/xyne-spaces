import { describe, expect, it } from 'vitest';
import { attachmentDownloadUrl, fileDownloadUrl } from './artifactDownloadUrl';

describe('file download urls', () => {
  it('reads a claw file through Xyne AI', () => {
    expect(fileDownloadUrl({ service: 'CLAW', refId: 'a/b' })).toBe(
      '/xyne-ai/v2/attachments/a%2Fb/download',
    );
    expect(attachmentDownloadUrl('a1')).toBe('/xyne-ai/v2/attachments/a1/download');
  });

  it('reads a file shared in a thread through Spaces', () => {
    expect(fileDownloadUrl({ service: 'SPACES', refId: 'f1' })).toBe('/attachments/f1/download');
  });
});
