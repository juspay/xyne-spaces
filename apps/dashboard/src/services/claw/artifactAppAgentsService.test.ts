import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aesOpen,
  aesSeal,
  openingKey,
  sealingKey,
} from '../../../../../packages/xyne-claw-shared/browser/sealed-box';
import { b64url, unb64url } from '../../../../../packages/xyne-claw-shared/browser/util';
import type { ArtifactAppAgentRun } from './artifactAppAgentsService';

// The real sealing, signing and opening; only IndexedDB is a map of one slot per database.
const slots = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../../../../packages/xyne-claw-shared/browser/util', async importOriginal => ({
  ...(await importOriginal<object>()),
  keySlot: (name: string): object => ({
    get: () => Promise.resolve(slots.get(name)),
    put: (value: unknown) => Promise.resolve(void slots.set(name, value)),
    clear: () => Promise.resolve(void slots.delete(name)),
  }),
}));

const {
  startArtifactAppAgentRun,
  openArtifactAppAgentRun,
  listArtifactAppAgentRuns,
  RunMismatchError,
} = await import('./artifactAppAgentsService');

const CONVERSATION = 'app_app-1_0123456789ab_triage';
const APP = { appId: 'app-1', key: 'triage' };
const PROMPT = 'Summarise the salary tickets';
const DEVICE_SLOT = 'xyne-claw-device';

let intakePair: CryptoKeyPair;
let intakePoint: Uint8Array<ArrayBuffer>;
let device: unknown;
beforeAll(async () => {
  intakePair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  intakePoint = new Uint8Array(await crypto.subtle.exportKey('raw', intakePair.publicKey));
  const signing = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ]);
  device = {
    id: 'dev1',
    privateKey: signing.privateKey,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
});

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}
let calls: Call[];
/** The conversation and agent claw-auth names, and its answer to `…/open` when it isn't the texts. */
let named: { conversationId: string; agentSlug: string };
let openFailure: number | undefined;
/** The run POST names, when it isn't the one asked for. */
let startedAs: Partial<typeof named>;
/** What `POST …/open` finds, by reference id. */
let texts: Record<string, string>;

const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200 });

/** claw-auth, with the data plane's part of opening a reference for the browser's key. */
async function claw(url: string, init: RequestInit = {}): Promise<Response> {
  const call: Call = {
    url,
    method: init.method ?? 'GET',
    headers: (init.headers ?? {}) as Record<string, string>,
    body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {},
  };
  calls.push(call);
  if (url.includes('/intake?')) {
    return json({
      ...named,
      intake: { keyId: 'k1', publicKey: b64url(intakePoint), org: 'o', user: 'u', agent: 'a' },
    });
  }
  if (url.endsWith('/open')) {
    if (openFailure) return new Response('{"error":"no"}', { status: openFailure });
    const { refs, key } = call.body as { refs: string[]; key: { publicKey: string } };
    const { epk, key: aes } = await sealingKey(unb64url(key.publicKey), 'claw-open/v1');
    const items: Record<string, string> = {};
    for (const id of refs) {
      const text = texts[id];
      if (text === undefined) continue;
      const box = await aesSeal(aes, `claw-open/v1|${id}`, new TextEncoder().encode(text));
      items[id] = b64url(box);
    }
    return json({ data: { epk: b64url(epk), items } });
  }
  return json({ run: { id: 'run-1', ...named, ...startedAs } });
}

beforeEach(() => {
  calls = [];
  named = { conversationId: CONVERSATION, agentSlug: 'helper' };
  openFailure = undefined;
  startedAs = {};
  texts = {};
  slots.set(DEVICE_SLOT, device);
  vi.stubGlobal('fetch', vi.fn(claw));
});

const signed = (headers: Record<string, string>): Record<string, unknown> =>
  JSON.parse(
    new TextDecoder().decode(unb64url(headers['x-claw-device-signature']!.split('.')[1]!)),
  ) as Record<string, unknown>;

describe('startArtifactAppAgentRun', () => {
  it('sends the prompt only as a box the data plane opens, signed for its conversation and agent', async () => {
    await startArtifactAppAgentRun({ ...APP, prompt: `  ${PROMPT}\n` });

    const [intake, start] = calls;
    expect(intake!.url).toContain('/artifact-app-agents/intake?appId=app-1&key=triage');
    expect(start).toMatchObject({ method: 'POST' });
    expect(Object.keys(start!.body).sort()).toEqual(['agentSlug', 'appId', 'key', 'sealedTask']);
    expect(JSON.stringify(calls)).not.toContain('salary');

    const box = start!.body['sealedTask'] as { epk: string; sealed: string };
    const aes = await openingKey(
      intakePair.privateKey,
      intakePoint,
      unb64url(box.epk),
      'claw-task/v1',
    );
    const aad = JSON.stringify(['claw-task/v1', 'k1', 'o', 'u', 'a', CONVERSATION]);
    expect(new TextDecoder().decode(await aesOpen(aes, aad, unb64url(box.sealed)))).toBe(PROMPT);

    const claims = signed(start!.headers);
    expect(claims).toMatchObject({ op: 'run', conversation: CONVERSATION, agent: 'helper' });
    expect(claims['transitKey']).toBe(start!.headers['x-claw-transit-key']);
    expect(claims).not.toHaveProperty('task');
  });

  it('sends the command of a prompt that has one in the open, and signs it', async () => {
    await startArtifactAppAgentRun({ ...APP, prompt: '/design a salary poster' });
    expect(calls[1]!.body['command']).toBe('/design');
    expect(signed(calls[1]!.headers)['command']).toBe('/design');
    expect(JSON.stringify(calls)).not.toContain('salary');
  });

  it('starts nothing in a browser without an approved device', async () => {
    slots.delete(DEVICE_SLOT);
    await expect(startArtifactAppAgentRun({ ...APP, prompt: PROMPT })).rejects.toMatchObject({
      reason: 'device-not-approved',
    });
    expect(calls.some(c => c.method === 'POST')).toBe(false);
    expect(JSON.stringify(calls)).not.toContain('salary');
  });

  it("signs and sends nothing for another app's, another key's or another agent's run", async () => {
    const wrong = [
      { ...named, conversationId: 'app_app-2_0123456789ab_triage' },
      { ...named, conversationId: 'app_app-1_0123456789ab_other' },
      { ...named, conversationId: 'app_app-1_0123456789ab_x_triage' },
      { ...named, conversationId: 'c-1' },
      { ...named, agentSlug: 'other' },
    ];
    for (named of wrong) {
      calls = [];
      await expect(
        startArtifactAppAgentRun({ ...APP, agentSlug: 'helper', prompt: PROMPT }),
      ).rejects.toBeInstanceOf(RunMismatchError);
      expect(calls.map(c => c.method)).toEqual(['GET']);
    }
  });

  it('stops when the run started is not the one it signed for', async () => {
    for (startedAs of [{ conversationId: 'app_app-2_0123456789ab_triage' }, { agentSlug: 'x' }]) {
      await expect(startArtifactAppAgentRun({ ...APP, prompt: PROMPT })).rejects.toBeInstanceOf(
        RunMismatchError,
      );
    }
  });

  it('reads the thread and the agent without the spaces around them', async () => {
    await startArtifactAppAgentRun({
      appId: 'app-1',
      key: ' triage ',
      agentSlug: ' helper',
      prompt: PROMPT,
    });
    expect(calls[0]!.url).toContain('agentSlug=helper&key=triage');
    expect(calls[1]!.body).toMatchObject({ key: 'triage', agentSlug: 'helper' });
    await listArtifactAppAgentRuns({ appId: 'app-1' }, ' triage ');
    expect(calls[2]!.url).toMatch(/&key=triage$/);
  });

  it('refuses an empty prompt and one over the limit before asking anything', async () => {
    for (const prompt of ['  ', 'x'.repeat(8001)]) {
      await expect(startArtifactAppAgentRun({ ...APP, prompt })).rejects.toThrow(/prompt is/);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('openArtifactAppAgentRun', () => {
  const ref = (n: number): string => `r_${String(n).repeat(24)}`;
  const listed = {
    id: 'run-1',
    conversationId: CONVERSATION,
    agentSlug: 'helper',
    status: 'completed',
    output: `⟦ref:${ref(1)}⟧`,
    toolInvocations: [{ toolName: 'search', args: `⟦ref:${ref(2)}⟧` }],
    citationTokens: [],
  } as unknown as ArtifactAppAgentRun;

  it("opens the answer and tool calls with this browser's key", async () => {
    texts = { [ref(1)]: 'Three tickets are open.', [ref(2)]: 'tickets' };
    expect(await openArtifactAppAgentRun(APP, listed)).toMatchObject({
      run: {
        output: 'Three tickets are open.',
        toolInvocations: [{ toolName: 'search', args: 'tickets' }],
      },
    });
    expect(calls[0]!.url).toContain(`/agent-chat/helper/chat/${CONVERSATION}/open`);
  });

  it('keeps the citations the run has, and drops the others', async () => {
    const [has, other] = ['[clf-abc123#1]', '[clf-def456#2]'];
    texts = { [ref(1)]: `One ${has}. Two ${other}.` };
    const { run } = await openArtifactAppAgentRun(APP, {
      ...listed,
      toolInvocations: [],
      citationTokens: [has],
    });
    expect(run.output).toContain(has);
    expect(run.output).not.toContain(other);
  });

  it('opens nothing while listing: only a run checked to be of this app is opened', async () => {
    const marker = `⟦text:t_${'a'.repeat(24)}⟧`;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string) => (
          calls.push({ url, method: 'GET', headers: {}, body: {} }),
          Promise.resolve(json({ runs: [{ ...listed, output: marker }] }))
        ),
      ),
    );
    expect((await listArtifactAppAgentRuns({ appId: 'app-1' })).runs[0]!.output).toBe(marker);
    expect(calls).toHaveLength(1);
  });

  it('gives no output, and says why, for an answer it cannot open', async () => {
    const opened = async (): Promise<unknown> => openArtifactAppAgentRun(APP, listed);
    expect(await opened()).toMatchObject({ sealed: 'unopenable', run: { output: null } });
    for (const [status, sealed] of [
      [403, 'unapproved'],
      [404, 'unopenable'],
      [503, 'unavailable'],
    ] as const) {
      openFailure = status;
      expect(await opened()).toMatchObject({ sealed, run: { output: null } });
    }
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    expect(await opened()).toMatchObject({ sealed: 'unavailable', run: { output: null } });
    slots.delete(DEVICE_SLOT);
    expect(await opened()).toMatchObject({ sealed: 'unapproved', run: { output: null } });
  });

  it("opens nothing of a run that isn't this app's thread", async () => {
    await expect(openArtifactAppAgentRun({ ...APP, key: 'other' }, listed)).rejects.toBeInstanceOf(
      RunMismatchError,
    );
    expect(calls).toHaveLength(0);
  });

  it('leaves a run without an answer as it is', async () => {
    const running = { ...listed, output: null, toolInvocations: null };
    expect(await openArtifactAppAgentRun(APP, running)).toEqual({ run: running });
    expect(calls).toHaveLength(0);
  });
});
