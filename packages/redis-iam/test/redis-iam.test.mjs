import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import tls from 'node:tls';
import { Redis } from 'ioredis';

/** Stands in for the metadata server that issues tokens and for a Valkey server that takes them. */
const USER = 'claw@project.iam.gserviceaccount.com';
const dir = mkdtempSync(path.join(tmpdir(), 'redis-iam-'));
const originalConnect = Redis.prototype.connect;
let installRedisIamAuth, redisConnectionOptions, metadata, valkey, own, other;
let answer; // 'token' | 'error' | 'hang'
let refuse; // the server refuses good tokens
let logins, sockets, clients;

function selfSigned(name) {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${name}`, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

before(async () => {
  own = selfSigned('own');
  other = selfSigned('other');
  metadata = http.createServer((req, res) => {
    if (answer === 'hang') return;
    res.setHeader('Metadata-Flavor', 'Google');
    res.setHeader('Content-Type', 'application/json');
    if (answer === 'error') res.statusCode = 403;
    if (req.url.endsWith('/email')) {
      res.setHeader('Content-Type', 'text/plain');
      return res.end(USER);
    }
    res.end(req.url.includes('/token') ? JSON.stringify({ access_token: 'token', expires_in: 1, token_type: 'Bearer' }) : '{}');
  });
  process.env.GCE_METADATA_HOST = `127.0.0.1:${await listen(metadata)}`;
  process.env.HOME = process.env.CLOUDSDK_CONFIG = dir; // no credentials file of the developer's
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  ({ installRedisIamAuth, redisConnectionOptions } = await import('../dist/index.js'));

  valkey = tls.createServer({ key: own.key, cert: own.cert }, (socket) => {
    let loggedIn = false;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (data) => {
      for (const command of data.toString().split(/(?=\*\d+\r\n\$)/)) {
        const [name, ...args] = command.split('\r\n').filter((_, i) => i > 0 && i % 2 === 0);
        if (name.toLowerCase() === 'auth') {
          logins.push(args);
          loggedIn = args[1] === 'token' && !refuse;
          socket.write(loggedIn ? '+OK\r\n' : '-WRONGPASS invalid\r\n');
        } else if (!loggedIn) socket.write('-NOAUTH Authentication required.\r\n');
        else socket.write(name.toLowerCase() === 'info' ? '$17\r\nredis_version:7.2\r\n' : '+PONG\r\n');
      }
    });
  });
  valkey.on('tlsClientError', () => {});
  await listen(valkey);
});

beforeEach(() => {
  answer = 'token';
  refuse = false;
  [logins, sockets, clients] = [[], new Set(), []];
});
afterEach(() => clients.forEach((c) => c.disconnect()));
after(() => {
  metadata.closeAllConnections();
  metadata.close();
  valkey.close();
  sockets.forEach((s) => s.destroy());
  rmSync(dir, { recursive: true, force: true });
});

/** A client of a class of its own, so each test installs its own hook. */
function client(ca = own.cert, options = {}, tokenErrors = []) {
  class Client extends Redis {}
  Client.prototype.connect = originalConnect;
  assert.equal(installRedisIamAuth(Client, { tlsCa: Buffer.from(ca).toString('base64'), onTokenError: (e) => tokenErrors.push(e.message) }), true);
  const redis = new Client({ host: '127.0.0.1', port: valkey.address().port, retryStrategy: () => 50, maxRetriesPerRequest: null, ...options });
  redis.on('error', () => {});
  clients.push(redis);
  return redis;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('logs in as the service account on connect and reconnect, replacing the client login and TLS options', async () => {
  const redis = client(own.cert, { username: 'stale', password: 'stale', tls: { rejectUnauthorized: false } });
  assert.equal(await redis.ping(), 'PONG');
  sockets.forEach((s) => s.destroy());
  await sleep(200);
  assert.equal(await redis.ping(), 'PONG');
  assert.deepEqual(logins, [[USER, 'token'], [USER, 'token']]);
});

test('never sends the token to a server another CA signed', async () => {
  const redis = client(other.cert, { tls: { rejectUnauthorized: false }, maxRetriesPerRequest: 1 });
  await assert.rejects(redis.ping());
  assert.deepEqual(logins, []);
});

const base64 = (text) => Buffer.from(text).toString('base64');

/** A client that logs in with a password, over TLS checked against `tlsCa`. */
function passwordClient(tlsCa) {
  const settings = { host: '127.0.0.1', port: valkey.address().port, tls: true, password: 'token', iamAuth: false, tlsCa };
  const redis = new Redis({ ...redisConnectionOptions(settings, Redis, console), username: USER, retryStrategy: () => 50, maxRetriesPerRequest: 1 });
  redis.on('error', () => {});
  clients.push(redis);
  return redis;
}

test('with a password: only sends it to a server the CA signed', async () => {
  for (const tlsCa of [base64(other.cert), undefined]) await assert.rejects(passwordClient(tlsCa).ping());
  assert.deepEqual(logins, []);
  assert.equal(await passwordClient(base64(other.cert + own.cert)).ping(), 'PONG');
  assert.deepEqual(logins, [[USER, 'token']]);
  assert.throws(() => passwordClient(base64('not a certificate')), /REDIS_TLS_CA/);
});

// Bull's settings: without a ready check, any open connection counts as ready.
const BULL = { enableReadyCheck: false, retryStrategy: (times) => Math.min(Math.exp(times), 20_000) };

for (const failure of ['error', 'hang']) {
  test(`without a token (${failure}) a client never connects, and its commands run once there is one`, async () => {
    answer = failure;
    const errors = [];
    const redis = client(own.cert, { ...BULL, connectTimeout: 200 }, errors);
    const ping = redis.ping();
    await sleep(900);
    assert.ok(errors.length >= 1);
    assert.equal(sockets.size, 0);
    assert.equal(redis.status, 'wait');
    answer = 'token';
    metadata.closeAllConnections();
    assert.equal(await ping, 'PONG');
    assert.deepEqual(logins, [[USER, 'token']]);
  });
}

test('a server that refuses the login is not flooded, and the client recovers', async () => {
  refuse = true;
  const redis = client(own.cert, BULL);
  await sleep(1_500);
  assert.ok(logins.length >= 2 && logins.length <= 5, `${logins.length} logins`);
  refuse = false;
  await sleep(2_500);
  assert.equal(await redis.ping(), 'PONG');
});

test('commands fail at the retry limit of their client while it keeps trying, then work again', async () => {
  answer = 'error';
  const redis = client(own.cert, { maxRetriesPerRequest: 1 });
  const started = Date.now();
  await assert.rejects(redis.ping(), /max retries per request limit/);
  assert.ok(Date.now() - started < 3_000, `${Date.now() - started} ms`);
  assert.equal(redis.status, 'wait');
  assert.equal(sockets.size, 0);
  answer = 'token';
  assert.equal(await redis.ping(), 'PONG');
});

test('connect() on a connected client is refused and opens no second connection', async () => {
  const redis = client();
  await redis.ping();
  await assert.rejects(redis.connect(), /already connecting\/connected/);
  await sleep(300);
  assert.equal(sockets.size, 1);
  assert.equal(await redis.ping(), 'PONG');
  redis.disconnect();
  await sleep(200);
  assert.deepEqual([...sockets].filter((socket) => !socket.destroyed), []);
});

test('a client closed while it waits to retry ends at once', async () => {
  const redis = client();
  await redis.ping();
  answer = 'error';
  await sleep(1_100); // the token expires, and the login counts as a long one
  sockets.forEach((s) => s.destroy());
  await sleep(300);
  const ping = redis.ping();
  redis.disconnect();
  await assert.rejects(ping, /Connection is closed/);
  assert.equal(redis.status, 'end');
});

test('a client closed between reconnects can connect again', async () => {
  const redis = client(own.cert, { retryStrategy: () => 5_000 });
  await redis.ping();
  sockets.forEach((s) => s.destroy());
  await sleep(100);
  assert.equal(redis.status, 'reconnecting');
  redis.disconnect();
  await redis.connect();
  assert.equal(await redis.ping(), 'PONG');
});

test('a client closed while its token loads does not connect', async () => {
  const redis = client();
  const ping = redis.ping();
  redis.disconnect();
  await assert.rejects(ping, /Connection is closed/);
  await sleep(100);
  assert.deepEqual(logins, []);
});

test('needs a CA in base64', () => {
  class Client extends Redis {}
  assert.throws(() => installRedisIamAuth(Client, { tlsCa: '' }), /REDIS_TLS_CA/);
  assert.throws(() => installRedisIamAuth(Client, { tlsCa: own.cert }), /REDIS_TLS_CA/);
});
