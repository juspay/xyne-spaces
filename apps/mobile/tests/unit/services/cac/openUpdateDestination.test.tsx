import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Linking, Platform } from 'react-native';

import { openUpdateDestination } from '@/src/services/cac/utils';

const mockConfig = { APP_VARIANT: 'prod' };
jest.mock('@/src/config', () => ({
  get APP_VARIANT(): string {
    return mockConfig.APP_VARIANT;
  },
}));

const OWN_PAGE = 'https://play.google.com/store/apps/details?id=test-device';

describe('openUpdateDestination on Android', () => {
  const openURL = jest.spyOn(Linking, 'openURL');

  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
    openURL.mockResolvedValue(undefined);
    mockConfig.APP_VARIANT = 'prod';
  });

  it.each([
    'https://evil.test/update.apk',
    'https://play.google.com.evil.test/apps/internaltest/1',
    'https://play.google.com/store/apps/details?id=com.evil',
    'intent://evil#Intent;end',
  ])('opens our own Play page instead of %s', async url => {
    await openUpdateDestination(url);
    expect(openURL).toHaveBeenCalledWith(OWN_PAGE);
  });

  it('keeps a Play testing link', async () => {
    const link = 'https://play.google.com/apps/internaltest/4701';
    await openUpdateDestination(link);
    expect(openURL).toHaveBeenCalledWith(link);
  });

  it('leaves the address of a sandbox build alone', async () => {
    mockConfig.APP_VARIANT = 'sandbox';
    await openUpdateDestination('https://builds.example.org/sandbox');
    expect(openURL).toHaveBeenCalledWith('https://builds.example.org/sandbox');
  });
});
