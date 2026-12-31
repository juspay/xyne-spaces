import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { IncomingSharePayload } from '@/src/features/share-target/nativeShareTarget';
import {
  fileNameFromUri,
  isLocalFileUri,
  normalizeIncomingSharePayload,
  sanitizeShareText,
} from '@/src/features/share-target/sharePayload';

const payload = (over: Partial<IncomingSharePayload> = {}): IncomingSharePayload => ({
  id: 'share-1',
  source: 'ios',
  receivedAt: 1,
  files: [],
  ...over,
});

describe('sanitizeShareText', (): void => {
  it('removes local file uri lines from shared text', (): void => {
    const uri = 'file:///private/var/mobile/tmp/documents/Abhinav_s_Resume.pdf';
    assert.equal(sanitizeShareText(`caption\n${uri}`), 'caption');
    assert.equal(sanitizeShareText(uri), '');
  });

  it('keeps normal text and http links', (): void => {
    assert.equal(sanitizeShareText('hello'), 'hello');
    assert.equal(sanitizeShareText('see https://example.com/doc'), 'see https://example.com/doc');
  });
});

describe('normalizeIncomingSharePayload', (): void => {
  it('never turns a file path in shared text into a file', (): void => {
    for (const source of ['ios', 'android'] as const) {
      const normalized = normalizeIncomingSharePayload(
        payload({
          source,
          text: 'hi\nfile:///var/mobile/Containers/Data/Application/APP/Library/secret.db',
          files: [],
        }),
      );
      assert.equal(normalized.text, 'hi');
      assert.deepEqual(normalized.files, []);
    }
  });

  it('sanitizes text but keeps existing files', (): void => {
    const normalized = normalizeIncomingSharePayload(
      payload({
        text: 'file:///tmp/leak.pdf\ncaption',
        files: [
          {
            uri: 'file:///group/share/resume.pdf',
            name: 'resume.pdf',
            type: 'application/pdf',
            size: 10,
          },
        ],
      }),
    );
    assert.equal(normalized.text, 'caption');
    assert.equal(normalized.files.length, 1);
    assert.equal(normalized.files[0]?.uri, 'file:///group/share/resume.pdf');
  });
});

describe('fileNameFromUri', (): void => {
  it('decodes the last path segment', (): void => {
    assert.equal(fileNameFromUri('file:///tmp/My%20Doc.pdf'), 'My Doc.pdf');
    assert.equal(isLocalFileUri('file:///tmp/a.pdf'), true);
  });
});
