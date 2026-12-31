import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { after, before, test } from 'node:test';
import { SsrfBlockedError, createSafeFetch } from '../dist/index.js';

let target;
let proxy;
let targetUrl;
let proxyUrl;
const tunnels = [];
const seen = [];

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

before(async () => {
  target = createServer((req, res) => {
    if (req.url === '/form') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      return req.on('end', () => res.end(`${req.headers['content-type']}\n${Buffer.concat(chunks)}`));
    }
    seen.push({ url: req.url, method: req.method, headers: req.headers });
    const redirect = { '/to-metadata': 'http://169.254.169.254/latest', '/to-other': 'http://93.184.215.15/echo' }[req.url];
    if (redirect) return res.writeHead(302, { location: redirect }).end();
    if (req.url === '/slow') return;
    if (req.url === '/big') {
      res.write('x'.repeat(100));
      return res.end('x'.repeat(100));
    }
    res.end('ok');
  });
  targetUrl = `http://127.0.0.1:${await listen(target)}`;

  // Stands in for Squid: every tunnel ends at the target, so public addresses need no network.
  proxy = createServer();
  proxy.on('connect', (req, socket, head) => {
    tunnels.push(req.url);
    const upstream = connect(target.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;
});

after(() => {
  for (const server of [target, proxy]) {
    server.closeAllConnections();
    server.close();
  }
  setImmediate(() => process.exit());
});

test('external refuses internal addresses, names and other schemes', async () => {
  const { safeFetchExternal, assertExternalUrl } = createSafeFetch({
    blockedHostSuffixes: ['.corp.example'],
    blockedHosts: ['claw.example.com'],
  });
  for (const url of [
    targetUrl,
    'http://localhost/',
    'http://169.254.169.254/',
    'http://10.0.0.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://metadata.google.internal/',
    'http://vespa.svc.cluster.local/',
    'http://wiki.corp.example/',
    'http://claw.example.com/',
    'file:///etc/passwd',
    'not a url',
  ]) {
    await assert.rejects(safeFetchExternal(url), SsrfBlockedError, url);
    await assert.rejects(assertExternalUrl(url), SsrfBlockedError, url);
  }
});

test('external goes through the proxy, and checks the address first', async () => {
  const { safeFetchExternal } = createSafeFetch({ proxyUrl });
  assert.equal(await (await safeFetchExternal('http://93.184.215.14/a')).text(), 'ok');
  assert.equal(tunnels.at(-1), '93.184.215.14:80');
  const before = tunnels.length;
  await assert.rejects(safeFetchExternal('http://10.0.0.1/'), SsrfBlockedError);
  assert.equal(tunnels.length, before);
});

test('a host on noProxy skips the proxy', async () => {
  const { safeFetchExternal } = createSafeFetch({ proxyUrl, noProxy: ['127.0.0.1'], allowPrivateHosts: true });
  const before = tunnels.length;
  assert.equal(await (await safeFetchExternal(`${targetUrl}/a`)).text(), 'ok');
  assert.equal(tunnels.length, before);
});

test('redirects are returned as they are unless asked, and each hop is checked', async () => {
  const { safeFetchExternal } = createSafeFetch({ proxyUrl });
  const response = await safeFetchExternal('http://93.184.215.14/to-metadata');
  assert.equal(response.status, 302);
  await assert.rejects(safeFetchExternal('http://93.184.215.14/to-metadata', { maxRedirects: 3 }), SsrfBlockedError);
});

test('a redirect to another origin carries no secret', async () => {
  const { safeFetchExternal } = createSafeFetch({ proxyUrl });
  await safeFetchExternal('http://93.184.215.14/to-other', {
    method: 'POST',
    body: 'secret',
    headers: { Authorization: 'Bearer secret', 'X-Api-Key': 'secret', 'User-Agent': 'test' },
    maxRedirects: 1,
  });
  const last = seen.at(-1);
  assert.equal(last.url, '/echo');
  assert.equal(last.method, 'GET');
  assert.equal(last.headers.authorization, undefined);
  assert.equal(last.headers['x-api-key'], undefined);
  assert.equal(last.headers['user-agent'], 'test');
});

test('internal calls a named service directly, and a path cannot leave it', async () => {
  const { safeFetchInternal } = createSafeFetch({
    proxyUrl,
    services: { api: { url: `${targetUrl}/base/` }, missing: { url: '' } },
  });
  const before = tunnels.length;
  assert.equal(await (await safeFetchInternal('api', '/search?q=1')).text(), 'ok');
  assert.equal(seen.at(-1).url, '/base/search?q=1');
  assert.equal(tunnels.length, before);
  for (const path of ['http://evil.example/', '@evil.example', '/../admin', '/%2e%2e/admin']) {
    await assert.rejects(safeFetchInternal('api', path), SsrfBlockedError, path);
  }
  await assert.rejects(safeFetchInternal('missing', '/'), /not configured/);
  await assert.rejects(safeFetchInternal('unknown', '/'), /not configured/);
});

test('timeout and response size limits', async () => {
  const { safeFetchInternal } = createSafeFetch({ services: { api: { url: targetUrl } } });
  await assert.rejects(safeFetchInternal('api', '/slow', { timeoutMs: 100 }), { name: 'TimeoutError' });
  const response = await safeFetchInternal('api', '/big', { maxResponseBytes: 150 });
  await assert.rejects(response.text());
});

test('a FormData body is sent as a form', async () => {
  const { safeFetchInternal } = createSafeFetch({ services: { api: { url: targetUrl } } });
  const body = new FormData();
  body.set('name', 'value');
  body.set('file', new Blob(['content']), 'a.txt');
  const sent = await (await safeFetchInternal('api', '/form', { method: 'POST', body })).text();
  assert.match(sent, /^multipart\/form-data; boundary=/);
  assert.match(sent, /name="name"\r\n\r\nvalue/);
  assert.match(sent, /filename="a.txt"/);
});
