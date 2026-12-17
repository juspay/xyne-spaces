import { UnreadableString, openForClient } from '@xyne/spec';

const mockConfig = { enc: { apiClientEncryptionEnabled: true } };
const provider = { compose: jest.fn(), matchKeywords: jest.fn(), notificationPreviewForLogin: jest.fn() };
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => ({ logger }));
jest.mock('./provider', () => ({ getEncryptionProvider: () => provider }));
// @xyne/shared ships ESM, which jest cannot load; the builder uses only this check from it.
jest.mock('@xyne/shared', () => ({ isCiphertextValue: (value: unknown) => typeof value === 'string' && value.startsWith('ENC:v1|') }));
// The package's entry pulls in ESM-only dependencies; the two templates under test come from their own file.
jest.mock('@xyne/transform', () => {
  const builds = jest.requireActual('@xyne/transform/utils/notificationPreview');
  return {
    runComposeTemplate: (template: string, inputs: never) =>
      template === 'notificationPreview' ? builds.buildNotificationPreview(inputs) : JSON.stringify(builds.buildKeywordMatches(inputs)),
  };
});
jest.mock('@/zero/zeroMetrics', () => ({ activeMutatorName: () => undefined, recordComposeError: jest.fn(), recordComposed: jest.fn() }));
jest.mock('@/services/otel/apiMetrics', () => ({ recordApiComposeError: jest.fn(), recordApiComposed: jest.fn() }));

import { composeNotificationPreview } from './notificationPreview';
import { matchKeywordsSafe, previewForLogin, previewForWorkspaceLogin } from './unreadableBuilder';

const STORED = 'ENC:v1|dek-1|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PREVIEW = 'ENC:v1|dek-1|bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const message = (content: string) => ({ content: UnreadableString.make(content), msgType: 'TEXT', hasAttachment: false });

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.enc.apiClientEncryptionEnabled = true;
});

describe('composeNotificationPreview', () => {
  it('asks for the notificationPreview template with the content as held, and wraps the result', async () => {
    provider.compose.mockResolvedValue([{ unchanged: false, value: PREVIEW }]);
    const preview = await composeNotificationPreview(message(STORED), 'ws-1');
    expect(openForClient(preview as UnreadableString)).toBe(PREVIEW);
    expect(provider.compose).toHaveBeenCalledWith({
      items: [{ template: 'notificationPreview', inputs: { content: STORED, msgType: 'TEXT', hasAttachment: false }, current: null }],
      entityId: 'ws-1',
      entityType: 'WORKSPACE',
    });
  });

  it('builds the preview here when client encryption is off', async () => {
    mockConfig.enc.apiClientEncryptionEnabled = false;
    const preview = await composeNotificationPreview(message('<p>hello <b>team</b></p>'), 'ws-1');
    expect(openForClient(preview as UnreadableString)).toBe('hello team');
    expect(provider.compose).not.toHaveBeenCalled();
  });

  it('answers undefined, and does not throw, when the preview cannot be built', async () => {
    provider.compose.mockRejectedValue(new Error('unsupported'));
    await expect(composeNotificationPreview(message(STORED), 'ws-1')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('previewForLogin', () => {
  it('has the preview encrypted for the login and wraps what comes back', async () => {
    provider.notificationPreviewForLogin.mockResolvedValue('ENC:v1|tk-1|cccc');
    const sealed = await previewForLogin(UnreadableString.make(PREVIEW), 'wa-1');
    expect(openForClient(sealed)).toBe('ENC:v1|tk-1|cccc');
    expect(provider.notificationPreviewForLogin).toHaveBeenCalledWith('wa-1', PREVIEW);
  });

  it('throws when the preview is refused for that login', async () => {
    provider.notificationPreviewForLogin.mockRejectedValue(new Error('403'));
    await expect(previewForLogin(UnreadableString.make(PREVIEW), 'wa-2')).rejects.toThrow('403');
  });

  it('hands the preview back as it is when client encryption is off', async () => {
    mockConfig.enc.apiClientEncryptionEnabled = false;
    const preview = UnreadableString.make('hello team');
    await expect(previewForLogin(preview, 'wa-1')).resolves.toBe(preview);
    expect(provider.notificationPreviewForLogin).not.toHaveBeenCalled();
  });
});

describe('previewForWorkspaceLogin', () => {
  const delivery = { channel: 'mobile_push' as const, notificationId: 'n-1' };

  it('answers the preview encrypted for the login', async () => {
    provider.notificationPreviewForLogin.mockResolvedValue('ENC:v1|tk-1|cccc');
    const sealed = await previewForWorkspaceLogin(UnreadableString.make(PREVIEW), 'wa-1', delivery);
    expect(openForClient(sealed as UnreadableString)).toBe('ENC:v1|tk-1|cccc');
  });

  it('answers undefined, and asks nothing, without a preview or without a login', async () => {
    await expect(previewForWorkspaceLogin(undefined, 'wa-1', delivery)).resolves.toBeUndefined();
    await expect(previewForWorkspaceLogin(UnreadableString.make(PREVIEW), undefined, delivery)).resolves.toBeUndefined();
    expect(provider.notificationPreviewForLogin).not.toHaveBeenCalled();
  });

  it('answers undefined, and does not throw, when the preview is refused for that login', async () => {
    provider.notificationPreviewForLogin.mockRejectedValue(new Error('403'));
    await expect(previewForWorkspaceLogin(UnreadableString.make(PREVIEW), 'wa-2', delivery)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('matchKeywordsSafe', () => {
  const keywords = new Map([
    ['u1', ['deploy', 'rollback']],
    ['u2', ['rollback']],
  ]);

  it('passes the content as held to the provider', async () => {
    provider.matchKeywords.mockResolvedValue({ u1: ['deploy'] });
    const matches = await matchKeywordsSafe(UnreadableString.make(STORED), keywords, { workspaceId: 'ws-1' });
    expect([...matches]).toEqual([['u1', ['deploy']]]);
    expect(provider.matchKeywords).toHaveBeenCalledWith({
      entityId: 'ws-1',
      entityType: 'WORKSPACE',
      content: STORED,
      keywordsByUser: { u1: ['deploy', 'rollback'], u2: ['rollback'] },
    });
  });

  it('matches here when client encryption is off', async () => {
    mockConfig.enc.apiClientEncryptionEnabled = false;
    const matches = await matchKeywordsSafe(UnreadableString.make('<p>please deploy now</p>'), keywords, { workspaceId: 'ws-1' });
    expect([...matches]).toEqual([['u1', ['deploy']]]);
    expect(provider.matchKeywords).not.toHaveBeenCalled();
  });

  it('asks nothing when nobody has keywords', async () => {
    await expect(matchKeywordsSafe(UnreadableString.make(STORED), new Map(), { workspaceId: 'ws-1' })).resolves.toEqual(new Map());
    expect(provider.matchKeywords).not.toHaveBeenCalled();
  });
});
