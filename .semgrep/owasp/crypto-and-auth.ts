// Fixtures for crypto-and-auth.yml, run by `semgrep --test .semgrep/owasp`.
import crypto from 'node:crypto';
import https from 'node:https';
import jwt from 'jsonwebtoken';

// ruleid: owasp-a02-weak-hash
crypto.createHash('md5');
// ruleid: owasp-a02-weak-hash
crypto.createHash('sha1');
// ok: owasp-a02-weak-hash
crypto.createHash('sha256');

// ruleid: owasp-a02-tls-verification-disabled
new https.Agent({ keepAlive: true, rejectUnauthorized: false });
// ok: owasp-a02-tls-verification-disabled
new https.Agent({ keepAlive: true, rejectUnauthorized: true });
// ruleid: owasp-a02-tls-verification-disabled
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

// ruleid: owasp-a02-insecure-random-secret
const resetToken = Math.random().toString(36).slice(2);
// ok: owasp-a02-insecure-random-secret
const sessionToken = crypto.randomBytes(32).toString('hex');
// ok: owasp-a02-insecure-random-secret
const jitterMs = Math.random() * 100;

// ruleid: owasp-a07-jwt-unsafe-verify
jwt.verify(sessionToken, 'key', { ignoreExpiration: true });
// ruleid: owasp-a07-jwt-unsafe-verify
jwt.verify(sessionToken, 'key', { algorithms: ['HS256', 'none'] });
// ok: owasp-a07-jwt-unsafe-verify
jwt.verify(sessionToken, 'key', { algorithms: ['HS256'] });

export { resetToken, jitterMs };
