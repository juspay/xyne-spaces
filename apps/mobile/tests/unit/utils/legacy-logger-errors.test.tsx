import { expect, it, jest } from '@jest/globals';

import { ServerWordedError } from '@/src/services/http/request-errors';
import { Event, logger } from '@/src/utils/logger';

jest.mock('expo-battery', () => ({ getBatteryLevelAsync: async () => 1 }));
jest.mock('expo-network', () => ({ getNetworkStateAsync: async () => ({ type: null }) }));

it('logs a server refusal without its text', () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const error = new ServerWordedError('priya@example.com was removed', 403);
  logger.error(Event.LOTUS_LOGIN_FAILED, { error });
  logger.logError(Event.LOTUS_LOGIN_FAILED, error);
  const lines = JSON.stringify(log.mock.calls);
  log.mockRestore();

  expect(lines).not.toContain('priya');
  expect(lines).toContain('"statusCode":403');
  expect(lines).toContain('"error_stack":"ServerWordedError: Message left out');
});
