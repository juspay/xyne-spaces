import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
it('TEI SIGTERM joins a blocked upstream and ignores a repeated signal', async () => {
  let upstreamResponse: import('node:http').ServerResponse | undefined;
  let received!: () => void;
  const admitted = new Promise<void>(done => { received = done; });
  const upstream = createServer((_req, res) => { upstreamResponse = res; received(); });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const upstreamPort = (upstream.address() as import('node:net').AddressInfo).port;
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = (reservation.address() as import('node:net').AddressInfo).port;
  await new Promise<void>(done => reservation.close(() => done()));
  const child = spawn(process.execPath, [resolve('tei-batch-proxy/tei-batch-proxy.js')], {
    env: { ...process.env, PORT: String(port), UPSTREAM_EMBEDDINGS_URL: `http://127.0.0.1:${upstreamPort}`, MAX_RETRIES: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', chunk => { logs += String(chunk); });
  child.stderr.on('data', chunk => { logs += String(chunk); });
  let client: ReturnType<typeof request> | undefined;
  try {
    for (let n = 0; n < 200 && !logs.includes('tei-batch-proxy listening'); n++) await sleep(10);
    expect(logs).toContain('tei-batch-proxy listening');
    const result = new Promise<{ code: number | undefined; body: string }>((done, reject) => {
      client = request({ host: '127.0.0.1', port, path: '/v1/embeddings', method: 'POST', headers: { 'content-type': 'application/json' } }, res => {
        let body = '';
        res.on('data', chunk => { body += String(chunk); });
        res.on('end', () => done({ code: res.statusCode, body }));
      });
      client.on('error', reject);
      client.end(JSON.stringify({ input: ['hello'], model: 'test' }));
    });
    await admitted;
    child.kill('SIGTERM');
    for (let n = 0; n < 100 && !logs.includes('shutdown started'); n++) await sleep(10);
    expect(logs).toContain('shutdown started');
    child.kill('SIGTERM');
    await sleep(50);
    expect(child.exitCode).toBeNull();
    upstreamResponse!.writeHead(200, { 'content-type': 'application/json' });
    upstreamResponse!.end(JSON.stringify({ data: [{ index: 0, embedding: [1, 2] }] }));
    const response = await result;
    expect(response.code).toBe(200);
    expect(JSON.parse(response.body).data).toHaveLength(1);
    expect(await exit).toEqual([0, null]);
  } finally {
    client?.destroy();
    child.kill('SIGKILL');
    upstream.closeAllConnections();
    await new Promise<void>(done => upstream.close(() => done()));
    await exit;
  }
});

it('TEI exits non-zero rather than claiming a successful drain on a stuck upstream', async () => {
  let received!: () => void;
  const admitted = new Promise<void>(done => { received = done; });
  const upstream = createServer((_req, _res) => { received(); });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const upstreamPort = (upstream.address() as import('node:net').AddressInfo).port;
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = (reservation.address() as import('node:net').AddressInfo).port;
  await new Promise<void>(done => reservation.close(() => done()));
  const child = spawn(process.execPath, [resolve('tei-batch-proxy/tei-batch-proxy.js')], {
    env: { ...process.env, PORT: String(port), UPSTREAM_EMBEDDINGS_URL: `http://127.0.0.1:${upstreamPort}`, TIMEOUT_MS: '60000', MAX_RETRIES: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = once(child, 'exit');
  let logs = '';
  child.stdout.on('data', chunk => { logs += String(chunk); });
  child.stderr.on('data', chunk => { logs += String(chunk); });
  let client: ReturnType<typeof request> | undefined;
  try {
    for (let n = 0; n < 200 && !logs.includes('tei-batch-proxy listening'); n++) await sleep(10);
    expect(logs).toContain('tei-batch-proxy listening');
    client = request({ host: '127.0.0.1', port, path: '/v1/embeddings', method: 'POST', headers: { 'content-type': 'application/json' } }, res => res.resume());
    client.on('error', () => {});
    client.end(JSON.stringify({ input: ['stuck'], model: 'test' }));
    await admitted;
    child.kill('SIGTERM');
    expect(await exit).toEqual([1, null]);
    expect(logs).toContain('shutdown incomplete');
  } finally {
    client?.destroy();
    child.kill('SIGKILL');
    upstream.closeAllConnections();
    await new Promise<void>(done => upstream.close(() => done()));
    await exit;
  }
}, 30_000);
