import test from 'node:test';
import assert from 'node:assert/strict';
import { runComposeTemplate } from '../dist/enc-contracts/compose.js';
import { unreadableResponsePaths } from '../dist/enc-contracts/api-route.js';
import { ticketReports } from '../dist/api/ticket-reports/index.js';

const convert = description => runComposeTemplate('ticketExportDescription', { description });

test('description export converts rich text, links, entities and block boundaries', () => {
  const text = convert('<p>Hello &amp; goodbye</p><ul><li>First</li><li>Second</li></ul><p><a href="https://example.com">Link</a></p>');
  assert.match(text, /Hello & goodbye/);
  assert.match(text, /First[\s\S]*Second/);
  assert.match(text, /https:\/\/example.com/);
  assert.doesNotMatch(text, /<\/?(?:p|li|ul|a)[ >]/);
});

test('empty descriptions and scripts produce no content', () => {
  for (const html of ['', '<p><br></p>', '<script>alert(1)</script><style>body{}</style>']) assert.equal(convert(html), '');
});

test('description export reserves room for the spreadsheet escape prefix', () => {
  assert.equal(convert('='.repeat(40000)).length, 32766);
  assert.equal(convert('<p>=SUM(A1:A2)</p>'), '=SUM(A1:A2)');
});

test('structured download marks every text cell and sheet name as unreadable response fields', () => {
  assert.deepEqual(unreadableResponsePaths(ticketReports.downloadData), [
    ['sheets', '[]', 'name'],
    ['sheets', '[]', 'cells', '[]', 'text'],
  ]);
  assert.equal(ticketReports.downloadExport.file, true);
  assert.equal(ticketReports.downloadData.file, false);
});
