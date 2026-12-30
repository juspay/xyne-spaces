/**
 * The SOS buttons act on the notification really on screen: an alert whose id is not that
 * notification's, or not a valid id, does nothing. The store, display and server calls are faked.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockDismiss = jest.fn<(alert: unknown) => Promise<void>>();
const mockAdd = jest.fn((alert: { id: string }) => ({ ...alert, ownerUserId: 'user-1' }));

jest.mock('react-native-notify-kit', () => ({
  EventType: { DISMISSED: 0, PRESS: 1, ACTION_PRESS: 2 },
}));
jest.mock('@/src/notifications/sos/actionsApi', () => ({
  dismissSosAlert: (alert: unknown) => mockDismiss(alert),
}));
jest.mock('@/src/notifications/sos/display', () => ({
  presentSosNotification: jest.fn(),
  silenceDisplayedSosNotification: jest.fn(),
}));
jest.mock('@/src/notifications/sos/store', () => ({
  addSosAlert: (alert: { id: string }) => mockAdd(alert),
  getOwnedSosAlert: () => null,
  isSosAlertAcknowledgedLocally: () => false,
}));

import { ACTION_SOS_ACKNOWLEDGE } from '@/src/notifications/config';
import { handleSosTrayEvent } from '@/src/notifications/sos/events';

const ALERT_ID = 'cmlgip2vx05oe95p792g2qybd';

const acknowledge = (notificationId: string, alertId: string) =>
  handleSosTrayEvent({
    type: 2,
    detail: {
      notification: {
        id: notificationId,
        data: { notificationType: 'sos_alert', notificationId: alertId, ownerUserId: 'user-1' },
      },
      pressAction: { id: ACTION_SOS_ACKNOWLEDGE },
    },
  } as never);

beforeEach(() => {
  mockDismiss.mockReset();
  mockDismiss.mockResolvedValue(undefined);
  mockAdd.mockClear();
});

describe('SOS acknowledge button', () => {
  it('dismisses the alert of the notification on screen', async () => {
    await acknowledge(ALERT_ID, ALERT_ID);
    expect(mockDismiss).toHaveBeenCalledWith(expect.objectContaining({ id: ALERT_ID }));
  });

  it('ignores an alert id that is not the notification’s', async () => {
    await expect(acknowledge(ALERT_ID, 'cotheralert0000000000000')).resolves.toBe(true);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockDismiss).not.toHaveBeenCalled();
  });

  it('ignores an id that is not valid, even when both match', async () => {
    await acknowledge('../users/me', '../users/me');
    expect(mockAdd).not.toHaveBeenCalled();
    expect(mockDismiss).not.toHaveBeenCalled();
  });
});
