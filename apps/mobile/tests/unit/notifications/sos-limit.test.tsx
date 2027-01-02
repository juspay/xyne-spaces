/** At most 25 SOS alerts wait at once, the newest kept, and one press acknowledges them all. */
import { beforeEach, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';

const mockStore = new Map<string, unknown>();
const mockDismiss = jest.fn<(alert: { id: string }) => Promise<void>>();
const mockDisplayed = jest.fn<() => Promise<unknown[]>>();

jest.mock('@/src/services/localStorage', () => ({
  getString: (key: string) => (key === '@lotus_user_id' ? 'u1' : undefined),
  getJson: (key: string) => mockStore.get(key),
  setJson: (key: string, value: unknown) => mockStore.set(key, value),
  deleteKeys: (keys: string[]) => keys.forEach(key => mockStore.delete(key)),
}));
jest.mock('react-native-notify-kit', () => ({
  __esModule: true,
  default: { getDisplayedNotifications: () => mockDisplayed() },
}));
jest.mock('uniwind', () => ({ useCSSVariable: () => '#000000' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock('lucide-react-native', () => ({ Siren: () => null }));
jest.mock('@/src/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { user_id: 'u1' }, isLoading: false, isSignedIn: true }),
}));
jest.mock('@/src/services/websocketService', () => ({
  websocketService: {
    connect: async () => undefined,
    on: () => undefined,
    emit: () => undefined,
    removeListener: () => undefined,
  },
}));
jest.mock('@/src/notifications/sos/siren', () => ({
  startSosSiren: async () => undefined,
  stopSosSiren: async () => undefined,
}));
jest.mock('@/src/notifications/sos/actionsApi', () => ({
  dismissSosAlert: (alert: { id: string }) => mockDismiss(alert),
}));

import { SosAlertHost } from '@/src/notifications/sos/SosAlertHost';
import {
  acknowledgeSosAlertInStore,
  addSosAlert,
  getSosAlertSnapshot,
  resetSosAlerts,
} from '@/src/notifications/sos/store';

const add = (id: string): unknown =>
  addSosAlert({ id, title: id, body: '', receivedAt: 1, rawData: {} });
const ids = (): string[] => getSosAlertSnapshot().alerts.map(alert => alert.id);

beforeEach(() => {
  mockStore.clear();
  resetSosAlerts();
  mockDisplayed.mockResolvedValue([]);
  mockDismiss.mockReset();
  mockDismiss.mockImplementation(async ({ id }) => acknowledgeSosAlertInStore(id));
});

it('keeps the newest 25', () => {
  for (let n = 1; n <= 30; n += 1) add(`a${n}`);
  expect(ids()).toHaveLength(25);
  expect(ids()[0]).toBe('a6');
  expect(ids()[24]).toBe('a30');
});

it('does not bring a banner back in place of a newer alert', async () => {
  for (let n = 1; n <= 25; n += 1) add(`a${n}`);
  mockDisplayed.mockResolvedValue([
    {
      notification: {
        data: { notificationType: 'sos_alert', notificationId: 'old', ownerUserId: 'u1' },
      },
    },
  ]);
  render(<SosAlertHost />);
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(mockDisplayed).toHaveBeenCalled();
  expect(ids()).not.toContain('old');
});

it('brings that banner back once an alert is acknowledged', async () => {
  for (let n = 1; n <= 25; n += 1) add(`a${n}`);
  const view = render(<SosAlertHost />);
  mockDisplayed.mockResolvedValue([
    {
      notification: {
        data: { notificationType: 'sos_alert', notificationId: 'old', ownerUserId: 'u1' },
      },
    },
  ]);
  await act(async () => {
    fireEvent.press(view.getByText('Acknowledge'));
  });
  expect(ids()).toContain('old');
});

it('acknowledges every alert with one press, offered only when there are several', async () => {
  add('a1');
  const view = render(<SosAlertHost />);
  expect(view.queryByText(/Acknowledge all/)).toBeNull();

  act(() => void add('a2'));
  act(() => void add('a3'));
  await act(async () => {
    fireEvent.press(view.getByText('Acknowledge all (3)'));
  });
  expect(mockDismiss).toHaveBeenCalledTimes(3);
  expect(ids()).toEqual([]);
});
