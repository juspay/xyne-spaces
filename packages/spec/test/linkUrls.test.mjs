import test from 'node:test';
import assert from 'node:assert/strict';

import { mutatorContracts } from '../dist/index.js';

const schema = mutatorContracts['links.create'].schema;

const link = (url) => ({
  id: 'link-1',
  url,
  title: 'A link',
  channelId: 'channel-1',
  createdAt: 1,
  updatedAt: 1,
});

test('a channel link saves with an http or https address', () => {
  for (const url of [
    'https://example.com/a?b=c',
    'http://localhost:5173/x',
    'HTTPS://EXAMPLE.COM',
  ]) {
    assert.equal(schema.safeParse(link(url)).success, true, url);
  }
});

test('a channel link that would run code or open local files is refused', () => {
  for (const url of [
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'not a link',
    '',
  ]) {
    assert.equal(schema.safeParse(link(url)).success, false, url);
  }
});
