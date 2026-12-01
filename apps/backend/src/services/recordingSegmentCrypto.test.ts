import { createCipheriv, createECDH, hkdfSync, randomBytes } from 'crypto';
import {
  openEgressObject,
  openRecordingGrant,
  parseClientKey,
  RecordingSegmentCryptoError,
} from './recordingSegmentCrypto';

/** Object sealed by the egress fork's Go code (pkg/recordingenc.Seal): key 0x07*32. */
const GO_VECTOR =
  '01a8a40bdf27f71b75ffe66e56cbf0a12969b08c0b3fbec1223eb6f47b96cb90e3c9d1e2972120c798db';

/** A grant built as the encryption service builds one (recording_storage_key_grant). */
function serviceGrant(params: {
  serverPrivate: ReturnType<typeof createECDH>;
  clientPoint: Buffer;
  recordingId: string;
  key: Buffer;
  exp: number;
  forRecording?: string;
}): string {
  const shared = params.serverPrivate.computeSecret(params.clientPoint);
  const salt = Buffer.concat([params.clientPoint, params.serverPrivate.getPublicKey()]);
  const wrap = Buffer.from(
    hkdfSync('sha256', shared, salt, Buffer.from(`recording-storage/v1${params.recordingId}`), 32)
  );
  const body = JSON.stringify({
    k: params.key.toString('base64'),
    recording: params.forRecording ?? params.recordingId,
    wk: 'x',
    exp: params.exp,
  });
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', wrap, iv);
  return Buffer.concat([
    iv,
    cipher.update(body, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
}

function keys(): {
  server: ReturnType<typeof createECDH>;
  client: ReturnType<typeof createECDH>;
  clientKey: string;
  serverKeys: string;
} {
  const server = createECDH('prime256v1');
  server.generateKeys();
  const client = createECDH('prime256v1');
  client.generateKeys();
  return {
    server,
    client,
    clientKey: `3:${client.getPrivateKey('hex')}`,
    serverKeys: `1:AAAA,2:${server.getPublicKey().toString('base64')}`,
  };
}

describe('recording storage key grant (stitch client)', () => {
  it('opens a grant made the way the encryption service makes it', () => {
    const { server, client, clientKey, serverKeys } = keys();
    const key = randomBytes(32);
    const grant = serviceGrant({
      serverPrivate: server,
      clientPoint: client.getPublicKey(),
      recordingId: 'rec-1',
      key,
      exp: Date.now() + 60_000,
    });
    expect(
      openRecordingGrant({
        clientKey,
        serverKeys,
        keyVersion: 2,
        recordingId: 'rec-1',
        grant,
      }).equals(key)
    ).toBe(true);
    expect(parseClientKey(clientKey).version).toBe(3);
  });

  it("refuses another client's key, another recording, an unknown server version and an expired grant", () => {
    const { server, client, clientKey, serverKeys } = keys();
    const key = randomBytes(32);
    const grant = serviceGrant({
      serverPrivate: server,
      clientPoint: client.getPublicKey(),
      recordingId: 'rec-1',
      key,
      exp: Date.now() + 60_000,
    });
    const other = createECDH('prime256v1');
    other.generateKeys();
    expect(() =>
      openRecordingGrant({
        clientKey: `3:${other.getPrivateKey('hex')}`,
        serverKeys,
        keyVersion: 2,
        recordingId: 'rec-1',
        grant,
      })
    ).toThrow(RecordingSegmentCryptoError);
    // Derived for rec-1, so asking for rec-2 derives another key and fails to open.
    expect(() =>
      openRecordingGrant({ clientKey, serverKeys, keyVersion: 2, recordingId: 'rec-2', grant })
    ).toThrow(RecordingSegmentCryptoError);
    expect(() =>
      openRecordingGrant({ clientKey, serverKeys, keyVersion: 9, recordingId: 'rec-1', grant })
    ).toThrow(/version 9/);
    expect(() =>
      openRecordingGrant({
        clientKey,
        serverKeys,
        keyVersion: 2,
        recordingId: 'rec-1',
        grant,
        now: Date.now() + 120_000,
      })
    ).toThrow(/expired/);
    const mislabelled = serviceGrant({
      serverPrivate: server,
      clientPoint: client.getPublicKey(),
      recordingId: 'rec-1',
      key,
      exp: Date.now() + 60_000,
      forRecording: 'rec-x',
    });
    expect(() =>
      openRecordingGrant({
        clientKey,
        serverKeys,
        keyVersion: 2,
        recordingId: 'rec-1',
        grant: mislabelled,
      })
    ).toThrow(/another recording/);
  });

  it('rejects malformed client keys', () => {
    expect(() => parseClientKey('nope')).toThrow(RecordingSegmentCryptoError);
    expect(() => parseClientKey('0:abcd')).toThrow(RecordingSegmentCryptoError);
  });
});

describe('egress objects', () => {
  const key = Buffer.alloc(32, 7);
  const sealed = Buffer.from(GO_VECTOR, 'hex');

  it('opens what the egress fork sealed', () => {
    expect(openEgressObject(key, 'rec-vector', 'seg_00007.ts', sealed).toString()).toBe(
      'hello mpeg-ts'
    );
  });

  it('binds each object to its recording and file name, and rejects tampering and plaintext', () => {
    expect(() => openEgressObject(key, 'rec-other', 'seg_00007.ts', sealed)).toThrow(
      RecordingSegmentCryptoError
    );
    expect(() => openEgressObject(key, 'rec-vector', 'seg_00008.ts', sealed)).toThrow(
      RecordingSegmentCryptoError
    );
    const flipped = Buffer.from(sealed);
    flipped[20] ^= 1;
    expect(() => openEgressObject(key, 'rec-vector', 'seg_00007.ts', flipped)).toThrow(
      RecordingSegmentCryptoError
    );
    expect(() =>
      openEgressObject(
        key,
        'rec-vector',
        'playlist.m3u8',
        Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n')
      )
    ).toThrow(/not an encrypted recording object/);
  });
});
