import { beforeEach, expect, it, vi } from 'vitest';
import type { McpPublishRequest } from '../clawAdminTypes';

const mocks = vi.hoisted(() => ({ headers: vi.fn(), request: vi.fn() }));
vi.mock('../clawDevice', () => ({
  clawAdminPasskeyHeaders: vi.fn(),
  clawConnectorAddressPasskeyHeaders: mocks.headers,
}));
vi.mock('../clawRequest', () => ({ clawApiRequest: mocks.request, clawRequest: vi.fn() }));

const { approveServerPublish } = await import('../clawAdminService');

const server: McpPublishRequest = {
  id: 'srv-1',
  orgId: 'org-1',
  name: 'Acme',
  type: 'acme',
  description: null,
  httpConfigTemplate: { url: 'https://mcp.acme.example/{{workspace}}/sse' },
  definitionUpdatedAt: '2026-12-26T00:00:00.000Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.headers.mockResolvedValue({ 'x-claw-admin-passkey': 'proof' });
});

it("approves a connector's URL and headers with a passkey approval for its org", async () => {
  await approveServerPublish('user-1', server);
  expect(mocks.headers).toHaveBeenCalledWith(
    'org-1',
    expect.stringMatching(/^acme https:\/\/mcp\.acme\.example [0-9a-f]{64}$/),
  );
  expect(mocks.request).toHaveBeenCalledWith(
    '/servers/publish-requests/srv-1/approve',
    expect.objectContaining({ headers: { 'x-claw-admin-passkey': 'proof' } }),
  );
});
