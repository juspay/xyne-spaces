/**
 * Uploads through React Native's real FormData, so what is asserted is the header iOS sends when
 * the app runs without certificates.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { mtlsMultipartUpload } from '@/src/utils/mtlsFileUpload';
import { mtlsFetch } from '@/src/utils/mtlsHttpClient';

jest.mock('@/src/utils/mtlsHttpClient', () => ({
  mtlsFetch: jest.fn(async () => ({ statusCode: 200, body: '{}', headers: {} })),
  getResponseText: (response: { body: string }) => response.body,
  fileUriToNativePath: (uri: string) => uri,
}));
// Encryption is off in these uploads; the shared package is ESM, which jest cannot load.
jest.mock('@xyne/shared', () => ({ isValidFileChunkSize: () => false }));
jest.mock('@/src/services/encryption/activeKeyring', () => ({
  getActiveKeyring: () => null,
  getActiveFileChunkSize: () => undefined,
}));
jest.mock('@/src/modules/transit-key/NativeTransitKeyModule', () => ({ LotusTransitKey: null }));

type Part = { string?: string; uri?: string; headers: Record<string, string> };

async function sentParts(
  options: Partial<Parameters<typeof mtlsMultipartUpload>[0]>,
): Promise<Part[]> {
  await mtlsMultipartUpload({ url: 'http://localhost/files', files: [], ...options });
  const body = jest.mocked(mtlsFetch).mock.calls[0]![1]!.body as unknown as {
    getParts: () => Part[];
  };
  return body.getParts();
}

const file = (name: string): { uri: string; name: string; type: string } => ({
  uri: 'file:///tmp/upload',
  name,
  type: 'text/csv',
});

describe('mtlsMultipartUpload file names', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    globalThis.FormData = jest.requireActual<{ default: typeof FormData }>(
      'react-native/Libraries/Network/FormData',
    ).default;
  });

  it.each([
    ['report 100% a+b.csv', 'report 100% a+b.csv'],
    ['रिपोर्ट é.pdf', 'रिपोर्ट é.pdf'],
    ['a%20b.csv', 'a%20b.csv'],
    ['a"b\\c/d\r\nX: y.csv', 'a_b_c_d__X: y.csv'],
  ])('sends %j as people see it', async (name, sent) => {
    const [part] = await sentParts({ files: [file(name)] });

    expect(part).toEqual({
      ...file(name),
      fieldName: 'files',
      headers: {
        'content-disposition': `form-data; name="files"; filename="${sent}"`,
        'content-type': 'text/csv',
      },
    });
  });

  it('keeps fields, repeated fields and empty thumbnails as they were', async () => {
    const parts = await sentParts({
      fields: { channelId: 'c 1', tags: ['a', 'b'] },
      files: [file('one.mp4'), file('two.csv')],
      thumbnails: [file('one thumb.jpg'), { uri: '', name: 'none', type: 'image/jpeg' }],
    });

    expect(parts.map(part => [part.headers['content-disposition'], part.string])).toEqual([
      ['form-data; name="channelId"', 'c 1'],
      ['form-data; name="tags"', 'a'],
      ['form-data; name="tags"', 'b'],
      ['form-data; name="files"; filename="one.mp4"', undefined],
      ['form-data; name="files"; filename="two.csv"', undefined],
      ['form-data; name="thumbnails"; filename="one thumb.jpg"', undefined],
      ['form-data; name="thumbnails"', ''],
    ]);
  });
});
