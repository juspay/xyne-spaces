import { afterAll, beforeAll, expect, it, jest } from '@jest/globals';

jest.mock('@/src/config', () => ({ TELEMETRY_CONFIG: { enabled: false } }));
jest.mock('@/src/services/localStorage', () => ({ getJson: () => null, setJson: jest.fn() }));

import { TELEMETRY_CONFIG } from '@/src/config';
import { setJson } from '@/src/services/localStorage';
import {
  clearStartupMetricsQueue,
  enqueueStartupMetrics,
} from '@/src/services/metrics/metricsQueue';

const config = TELEMETRY_CONFIG as { enabled: boolean };
const payload = { appVersion: '1' } as never;
const runtime = globalThis as unknown as { __DEV__: boolean };

beforeAll(() => {
  jest.useFakeTimers();
  runtime.__DEV__ = false;
});
afterAll(() => {
  runtime.__DEV__ = true;
  jest.useRealTimers();
});

it('keeps no startup metrics when metrics are switched off', async () => {
  config.enabled = false;
  await enqueueStartupMetrics(payload);
  expect(setJson).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

it('saves them until they can be sent when metrics are on', async () => {
  config.enabled = true;
  await enqueueStartupMetrics(payload);
  expect(setJson).toHaveBeenCalledWith(expect.any(String), [payload]);
  clearStartupMetricsQueue();
});
