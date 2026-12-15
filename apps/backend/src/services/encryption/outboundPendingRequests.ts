/**
 * The backend's side of the outbound-credential access check. Before it asks the encryption
 * service for a request with a credential (`sendWithCredential`), the backend records what it is
 * about to ask for under a fresh one-time id. The encryption service then calls back
 * (`POST /internal/outbound/verify`, `api/internal/outboundVerify.controller.ts`) with what it was
 * actually asked; the request is allowed only when that matches the record, and the record is
 * spent, so each request id confirms exactly one request.
 *
 * Kept in Redis, shared by the backend and the workers, so a worker's request is confirmed by the
 * backend's verify route.
 */
import { createHash, randomBytes } from 'node:crypto';
import { redisService } from '@/services/redisService';
import type { OutboundResource } from '@/services/encryption/types';

const KEY_PREFIX = 'outbound:pending:';
/** Covers the seal, the callback and the gateway's own minute. */
const TTL_SECONDS = 120;

/** What a request with a credential was registered as. */
export interface PendingOutboundRequest {
  /** The credential's name. */
  credential: string;
  purpose: string;
  workspaceId: string;
  method: string;
  path: string;
  /** SHA-256 (hex) of the body exactly as sent to the encryption service. */
  bodySha256: string;
  /** What the request is made for. */
  resource: OutboundResource;
}

/** What the encryption service says it was asked for (its verify callback's body). */
export interface OutboundVerifyQuestion {
  requestId: string;
  name: string;
  purpose: string;
  workspaceId: string;
  method: string;
  path: string;
  bodySha256: string;
  resource: OutboundResource;
}

const key = (requestId: string) => `${KEY_PREFIX}${requestId}`;

export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The fields a question must match, in a fixed order. */
const MATCHED = ['purpose', 'workspaceId', 'method', 'path', 'bodySha256'] as const satisfies readonly (keyof PendingOutboundRequest & keyof OutboundVerifyQuestion)[];

export const outboundPendingRequests = {
  /** Records a request about to be made; its one-time id. */
  async register(request: Omit<PendingOutboundRequest, 'bodySha256'> & { body: string }): Promise<string> {
    const requestId = randomBytes(24).toString('base64url');
    const { body, ...rest } = request;
    const record: PendingOutboundRequest = { ...rest, bodySha256: sha256Hex(body) };
    await redisService.set(key(requestId), JSON.stringify(record), TTL_SECONDS);
    return requestId;
  },

  /**
   * Whether `question` is the request registered under its id. The record is spent either way
   * (read and deleted in one step), so a request id is never confirmed twice.
   */
  async spend(question: OutboundVerifyQuestion): Promise<boolean> {
    const raw = (await redisService.getClient().eval(
      `
        local value = redis.call('GET', KEYS[1])
        if value then redis.call('DEL', KEYS[1]) end
        return value
      `,
      1,
      key(question.requestId),
    )) as string | null;
    if (!raw) return false;
    let record: PendingOutboundRequest;
    try {
      record = JSON.parse(raw) as PendingOutboundRequest;
    } catch {
      return false;
    }
    return record.credential === question.name && MATCHED.every((field) => record[field] === question[field]) && sameResource(record.resource, question.resource);
  },
};

function sameResource(a: OutboundResource | undefined, b: OutboundResource): boolean {
  return !!a && a.type === b.type && a.id === b.id && (a.part ?? null) === (b.part ?? null);
}
