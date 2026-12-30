import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');

/** Every call of `opener`, up to its closing bracket. */
const calls = (source: string, opener: RegExp): string[] =>
  [...source.matchAll(opener)].map(match => {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    do {
      if (source[end] === '(') depth += 1;
      if (source[end] === ')') depth -= 1;
      end += 1;
    } while (depth > 0 && end < source.length);
    return source.slice(match.index, end);
  });

describe('device log', () => {
  it('gets no path, URL, file name or error text from Android transfers', () => {
    const logs = calls(
      read('plugins/android-modules/http/MtlsNetworkClient.kt'),
      /\bLog\.[a-z]+\(/g,
    );
    assert.ok(logs.length > 10);
    for (const log of logs) {
      assert.doesNotMatch(log, /[pP]ath\b|\$\{?url|fileName|\.message|", \w+\)$/);
    }
  });

  it('gets no path from a failed iOS upload', () => {
    const source = read('plugins/ios-modules/CertificateModule.swift');
    assert.match(source, /"Failed to read multipart file"/);
  });

  it('gets no id, path or raw error from draft attachments', () => {
    const logs = calls(read('src/hooks/useDraftAttachments.ts'), /\bconsole\.[a-z]+\(/g);
    assert.ok(logs.length > 10);
    for (const log of logs) {
      assert.doesNotMatch(log, /\b\w*Ids?\b|\buri\b|[pP]ath\b|[fF]ilename|\berror,/);
    }
  });
});
