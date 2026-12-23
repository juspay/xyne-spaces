import { createHash } from 'node:crypto';
import { AccessToken, TwirpError, type VideoGrant } from 'livekit-server-sdk';
import { jsonMergeTemplate, type FieldFacts, type GatewayAnswerName } from '@xyne/spec';
import { config } from '@/config/env';
import { isEgressGatewayOn, sendExternal, sendLivekit, type ExternalResponse } from '@/services/encryption/egress';
import { answerFact, gatewayAnswerFacts, gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';
import type { LivekitOperation } from '@/services/encryption/types';
import { composeSafe } from '@/services/encryption/unreadableBuilder';

/** The livekit-server-sdk default, in seconds. */
const DEFAULT_TIMEOUT_SECONDS = 10;
/** Sealing the request and reading the answer, on top of LiveKit's own time. */
const GATEWAY_OVERHEAD_SECONDS = 5;

/** The transport inside each livekit-server-sdk client (its `Rpc`, which the package does not export). */
interface LiveKitRpc {
  request(service: string, method: string, data: unknown, headers: Record<string, string>, timeout?: number): Promise<unknown>;
}

type Facts = Record<string, FieldFacts>;
type Raw = Record<string, unknown>;

/**
 * The LiveKit server API (rooms, agent dispatch, recording) through the egress gateway. Used when the
 * gateway is on and can reach LiveKit: it delivers to public https hosts only, so a local ws://
 * LiveKit stays direct.
 */
export function livekitThroughGateway(livekitUrl: string = config.livekit.url): boolean {
  return isEgressGatewayOn() && config.enc.enableDbEncryption && /^(wss|https):/i.test(livekitUrl);
}

/** The gateway holds our LiveKit API key pair and this process does not: it signs and checks every token. */
export function gatewaySigns(): boolean {
  return config.livekit.signing === 'gateway';
}

/** For a token or a webhook's check, which the gateway answers itself. */
const SIGNING_TIMEOUT_MS = 5_000;
const WEBHOOK_ATTEMPTS = 3;

async function livekitAnswer(operation: LivekitOperation): Promise<Raw> {
  const answer = await sendLivekit(operation, { timeoutMs: SIGNING_TIMEOUT_MS });
  return rawOf(answer.body);
}

/** A LiveKit token signed by the gateway, which decides its permissions. */
export async function gatewayToken(operation: Extract<LivekitOperation, { type: 'join-token' | 'agent-token' }>): Promise<string> {
  const { token } = await livekitAnswer(operation);
  if (typeof token !== 'string' || !token) throw new Error(`Egress gateway answered no ${operation.type}`);
  return token;
}

/**
 * Whether LiveKit signed this webhook. The gateway gets the body's hash, not the body. Throws when it
 * can't be asked, after a few tries: the event is then neither valid nor forged.
 */
export async function gatewayVerifiesWebhook(body: Buffer, token: string): Promise<boolean> {
  const operation = { type: 'verify-webhook', token, bodySha256: createHash('sha256').update(body).digest('base64') } as const;
  for (let attempt = 1; ; attempt++) {
    try {
      const { valid } = await livekitAnswer(operation);
      if (typeof valid !== 'boolean') throw new Error('Egress gateway answered no webhook check');
      return valid;
    } catch (error) {
      if (attempt === WEBHOOK_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 200));
    }
  }
}

function rawOf(value: unknown): Raw {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : {};
}

/** The items of an array field, each with its indexed path (`rooms[2]`) for its facts. */
function items<T>(list: unknown, at: string, item: (path: string, raw: Raw) => T): T[] {
  return (Array.isArray(list) ? list : []).map((raw, index) => item(`${at}[${index}]`, rawOf(raw)));
}

/** An enum as LiveKit sent it: a number as it is (never encrypted), a name through its fact. */
function enumValue(facts: Facts, path: string, raw: unknown): string | number | undefined {
  return typeof raw === 'number' ? raw : answerFact(facts, path, 'externalId');
}

function dispatchOf(facts: Facts, at: string, raw: Raw): Raw {
  return {
    id: answerFact(facts, `${at}id`, 'externalId'),
    agentName: answerFact(facts, `${at}agentName`, 'externalId'),
    state: {
      jobs: items(rawOf(raw.state).jobs, `${at}state.jobs`, (job) => ({
        state: {
          workerId: answerFact(facts, `${job}.state.workerId`, 'externalId'),
          participantIdentity: answerFact(facts, `${job}.state.participantIdentity`, 'externalId'),
        },
      })),
    },
  };
}

/**
 * The answers the backend reads, by `Service/Method`: rebuilt from their facts (ids, enum names) and
 * their numbers and booleans (the gateway encrypts strings only), as the SDK parses them. A field the
 * backend does not read (names, metadata, messages) never comes back. Every other method's answer is
 * not read at all.
 */
const READS: Record<string, { answer: GatewayAnswerName; build: (facts: Facts, body: Raw) => Raw }> = {
  'RoomService/ListRooms': {
    answer: 'livekitRooms',
    build: (facts, body) => ({
      rooms: items(body.rooms, 'rooms', (at, raw) => ({
        name: answerFact(facts, `${at}.name`, 'externalId'),
        sid: answerFact(facts, `${at}.sid`, 'externalId'),
        numParticipants: typeof raw.numParticipants === 'number' ? raw.numParticipants : undefined,
      })),
    }),
  },
  'RoomService/ListParticipants': {
    answer: 'livekitParticipants',
    build: (facts, body) => ({
      participants: items(body.participants, 'participants', (at, raw) => ({
        identity: answerFact(facts, `${at}.identity`, 'externalId'),
        kind: enumValue(facts, `${at}.kind`, raw.kind),
        tracks: items(raw.tracks, `${at}.tracks`, (track, rawTrack) => ({
          sid: answerFact(facts, `${track}.sid`, 'externalId'),
          source: enumValue(facts, `${track}.source`, rawTrack.source),
          muted: rawTrack.muted === true,
        })),
      })),
    }),
  },
  'AgentDispatchService/CreateDispatch': { answer: 'livekitDispatch', build: (facts, body) => dispatchOf(facts, '', body) },
  'AgentDispatchService/ListDispatch': {
    answer: 'livekitDispatches',
    build: (facts, body) => ({ agentDispatches: items(body.agentDispatches, 'agentDispatches', (at, raw) => dispatchOf(facts, `${at}.`, raw)) }),
  },
  'Egress/StartRoomCompositeEgress': {
    answer: 'livekitEgress',
    build: (facts, body) => ({ egressId: answerFact(facts, 'egressId', 'externalId'), status: enumValue(facts, 'status', body.status) }),
  },
  'Egress/ListEgress': {
    answer: 'livekitEgressList',
    build: (facts, body) => ({
      items: items(body.items, 'items', (at, raw) => ({
        egressId: answerFact(facts, `${at}.egressId`, 'externalId'),
        status: enumValue(facts, `${at}.status`, raw.status),
      })),
    }),
  },
};

/** Without the undefined values (a field whose fact was not shaped), so the SDK's fromJson takes it. */
function defined(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

/** The error the SDK throws for the same answer: callers read its `status` and `code` (isLiveKitNotFoundError); LiveKit's message is not read. */
async function twirpError(answer: ExternalResponse): Promise<TwirpError> {
  const code = answer.body !== null && typeof answer.body === 'object'
    ? answerFact(await gatewayAnswerFacts('livekitError', answer, ''), 'code', 'externalId')
    : undefined;
  return new TwirpError('TwirpError', `LiveKit answered ${answer.status}`, answer.status, code);
}

function originOf(livekitUrl: string): string {
  return livekitUrl.replace(/^ws/i, 'http').replace(/\/+$/, '');
}

async function callLiveKit(
  service: string,
  method: string,
  data: unknown,
  headers: Record<string, string>,
  timeout: number,
  workspaceId?: string,
): Promise<ExternalResponse> {
  const timeoutMs = (timeout + GATEWAY_OVERHEAD_SECONDS) * 1000;
  if (gatewaySigns()) {
    const signed = await sendLivekit({ type: 'api', service, method, timeoutSecs: Math.ceil(timeout) }, { body: data, workspaceId, timeoutMs });
    if (signed.status < 200 || signed.status >= 300) throw await twirpError(signed);
    return signed;
  }
  const url = `${originOf(config.livekit.url)}/twirp/livekit.${service}/${method}`;
  const requestHeaders = { 'Content-Type': 'application/json', ...headers };
  const answer = await sendExternal({
    operation: `livekit.${service}.${method}`,
    direct: { url, headers: requestHeaders },
    // Every string of the answer comes back encrypted for the backend's lane: it reads facts of it, never the text.
    target: { type: 'request', url, method: 'POST', headers: requestHeaders, timeoutSecs: Math.ceil(timeout) },
    body: data,
    ...(workspaceId ? { workspaceId } : {}),
    timeoutMs,
  });
  if (answer.status < 200 || answer.status >= 300) throw await twirpError(answer);
  return answer;
}

class GatewayRpc implements LiveKitRpc {
  async request(service: string, method: string, data: unknown, headers: Record<string, string>, timeout = DEFAULT_TIMEOUT_SECONDS): Promise<unknown> {
    const answer = await callLiveKit(service, method, data, headers, timeout);
    const read = READS[`${service}/${method}`];
    if (!read) return {};
    return defined(read.build(await gatewayAnswerFacts(read.answer, answer, ''), rawOf(answer.body)));
  }
}

/** The server API's bearer token, as the SDK makes it (ServiceBase.authHeader). */
async function serverAuth(grant: VideoGrant): Promise<Record<string, string>> {
  if (gatewaySigns()) return {};
  const token = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, { ttl: '10m' });
  token.addGrant(grant);
  return { Authorization: `Bearer ${await token.toJwt()}` };
}

/**
 * A room's metadata with `patch` set over it, through the gateway, without the backend reading it: the
 * metadata comes back sealed for the call's workspace (livekitRoomMetadata), compose jsonMerge sets the
 * backend's keys over it, and the sealed result is opened only inside the seal of UpdateRoomMetadata.
 * False when the room does not exist.
 */
export async function mergeRoomMetadataSealed(roomName: string, workspaceId: string, patch: Record<string, unknown>): Promise<boolean> {
  const listed = await callLiveKit('RoomService', 'ListRooms', { names: [roomName] }, await serverAuth({ roomList: true }), DEFAULT_TIMEOUT_SECONDS);
  const { facts, sealed } = await gatewayAnswerUnreadable('livekitRoomMetadata', listed, workspaceId);
  const index = items(rawOf(listed.body).rooms, 'rooms', (at) => answerFact(facts, `${at}.name`, 'externalId')).indexOf(roomName);
  if (index === -1) return false;
  const merged = await composeSafe(
    { template: jsonMergeTemplate, inputs: { json: sealed[`rooms[${index}].metadata`] ?? null, patch: patch as never } },
    { workspaceId },
  );
  if (!('value' in merged)) throw new Error('jsonMerge compose returned no value');
  await callLiveKit(
    'RoomService',
    'UpdateRoomMetadata',
    { room: roomName, metadata: merged.value },
    await serverAuth({ roomAdmin: true, room: roomName }),
    DEFAULT_TIMEOUT_SECONDS,
    workspaceId,
  );
  return true;
}

/**
 * A livekit-server-sdk client (RoomServiceClient, AgentDispatchClient, EgressClient) for our LiveKit,
 * with its calls sent through the egress gateway when LiveKit is reached that way.
 */
export function createLiveKitClient<T extends object>(Client: new (host: string, apiKey: string, secret: string) => T): T {
  const { url, apiKey, apiSecret } = config.livekit;
  const client = new Client(url, apiKey, apiSecret);
  if (!livekitThroughGateway(url)) return client;
  // The SDK takes no transport of its own, so its private one is replaced.
  if (!('rpc' in client)) throw new Error('livekit-server-sdk client has no rpc transport to replace');
  (client as { rpc: LiveKitRpc }).rpc = new GatewayRpc();
  // The SDK signs each call before it reaches the transport; there is nothing to sign with here.
  if (gatewaySigns()) (client as { authHeader?: () => Promise<Record<string, string>> }).authHeader = async () => ({});
  return client;
}
