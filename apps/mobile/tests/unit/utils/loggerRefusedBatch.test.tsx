import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import axios, { AxiosError, type AxiosResponse } from 'axios';

import { Event, logger } from '@/src/utils/logger';

jest.mock('expo-network', () => ({
  getNetworkStateAsync: (): Promise<{ type: string }> => Promise.resolve({ type: 'WIFI' }),
}));
jest.mock('@/src/config', () => ({
  APP_VARIANT: 'prod',
  PUBLIC_DEEP_LINK_ORIGIN: 'https://example.org',
  LOGGER_CONFIG: {
    eventsEndpoint: 'https://example.org/godel/events',
    flushIntervalInMs: 10_000,
    maxBatchSize: 10,
    maxRetries: 0,
    remoteLoggingEnabled: true,
  },
}));

const post = jest.spyOn(axios, 'post');

const answer = (status: number): AxiosError =>
  new AxiosError('refused', undefined, undefined, undefined, { status, data: {} } as AxiosResponse);

const sentStages = (): unknown[] =>
  post.mock.calls.map(([, logs]) => (logs as { stage: string }[]).map(({ stage }) => stage));

describe('logger delivery', () => {
  beforeEach(async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await logger.setEmailId('');
    post.mockReset();
  });

  it.each([400, 404, 413])('drops a batch refused with %i and sends newer logs', async status => {
    post.mockRejectedValueOnce(answer(status)).mockResolvedValue({});

    logger.info(Event.LOTUS_AUTH_CHECK, { stage: 'refused' });
    await logger.flushLogs();
    logger.info(Event.LOTUS_AUTH_CHECK, { stage: 'newer' });
    await logger.flushLogs();

    expect(sentStages()).toEqual([['refused'], ['newer']]);
  });

  it.each([401, 429, 503])('keeps a batch answered with %i for the next try', async status => {
    post.mockRejectedValueOnce(answer(status)).mockResolvedValue({});

    logger.info(Event.LOTUS_AUTH_CHECK, { stage: 'kept' });
    await logger.flushLogs();
    await logger.flushLogs();

    expect(sentStages()).toEqual([['kept'], ['kept']]);
  });

  it('keeps a batch when there is no network', async () => {
    post.mockRejectedValueOnce(new AxiosError('Network Error')).mockResolvedValue({});

    logger.info(Event.LOTUS_AUTH_CHECK, { stage: 'kept' });
    await logger.flushLogs();
    await logger.flushLogs();

    expect(sentStages()).toEqual([['kept'], ['kept']]);
  });
});
