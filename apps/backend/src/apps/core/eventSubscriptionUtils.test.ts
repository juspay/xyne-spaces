// A normal app's webhook never carries a Claw user token, also when the lookup of which recipients are
// Claw's agents fails and an agent is taken for a normal app.
const mockFetch = jest.fn(async (_url: string, _init: { body: string }) => new Response('{}', { status: 200 }));
const mockAgents = jest.fn(async (_ids: string[]): Promise<{ botUserId: string }[]> => []);

jest.mock('@/config/env', () => ({ config: { internal: {} } }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
jest.mock('@/database/repositories', () => ({ repositories: {} }));
jest.mock('@/database/repositories/installedAppsRepository', () => ({
  InstalledAppsRepository: class {
    findWithWebhooksByUserIds = async (ids: string[]) => ids.map((userId) => ({ userId, webhookUrl: 'https://app.example/hook', app: { signingSecret: 'made-up' } }));
  },
}));
jest.mock('@/utils/urlUtils', () => ({ isValidUrl: () => true }));
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: jest.fn() }));
jest.mock('@/services/encryption/egress', () => ({ externalBody: (v: unknown) => JSON.stringify(v) }));
jest.mock('@/services/encryptionService', () => ({ decrypt: (v: string) => v }));
jest.mock('./appUrlResolver', () => ({ prepareAppWebhookDispatch: async (url: string, headers: object) => ({ url, headers, isInternal: false }) }));
jest.mock('@/utils/ssrfGuard', () => ({ safeWebhookFetch: mockFetch }));
jest.mock('@/claw/events', () => ({ agentInstallsForUsers: mockAgents, dispatchAgentEvent: jest.fn() }));

import type { BaseAppEvent } from '@/apps/types';
import { handleEventSubscriptionsForUsers } from './eventSubscriptionUtils';

it('is left out of what a normal app is sent', async () => {
  mockAgents.mockRejectedValueOnce(new Error('database is down'));
  const event = { eventType: 'APP_MENTIONED', timestamp: 't', payload: { userId: 'u1', messageId: 'm1', clawUserToken: 'made-up-token' } } as unknown as BaseAppEvent;
  await handleEventSubscriptionsForUsers(event, ['agent-1']);
  await new Promise(setImmediate);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(mockFetch.mock.calls[0]![1].body)).toEqual({ eventType: 'APP_MENTIONED', timestamp: 't', payload: { userId: 'u1', messageId: 'm1' } });
});
