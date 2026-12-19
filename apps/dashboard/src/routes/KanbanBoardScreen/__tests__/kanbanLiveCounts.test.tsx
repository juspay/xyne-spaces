// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getKanbanCounts: vi.fn(),
  decryptSocketPayload: vi.fn(),
  handlers: new Map<string, (event: unknown) => void>(),
}));

vi.mock('../../../services/ticketService', () => ({
  getKanbanCounts: mocks.getKanbanCounts,
  getTrackKanbanCounts: vi.fn(),
}));
vi.mock('../../../services/encryptionInterceptors', () => ({
  decryptSocketPayload: mocks.decryptSocketPayload,
}));
vi.mock('../../../services/clients/socketClient', () => ({
  websocketService: {
    isConnectedToServer: (): boolean => true,
    connect: vi.fn(),
    emit: vi.fn(),
    on: (name: string, handler: (event: unknown) => void) => mocks.handlers.set(name, handler),
    removeListener: vi.fn(),
  },
}));
vi.mock('../../../hooks/usePageCoverage', () => ({ usePollWhenShown: () => (): boolean => true }));
vi.mock('../../../zero/queries', () => ({ parseAssigneeFilter: vi.fn() }));

import { FormFieldType } from '@xyne/shared';
import { useKanbanCounts } from '../useKanbanCounts';

type Counts = Record<string, number>;
let counts: Counts = {};
let root: Root;

function Board(): null {
  const { groups } = useKanbanCounts({
    viewMode: 'board',
    boardId: 'b1',
    groupBy: {
      type: 'formField',
      fieldId: 'city',
      fieldName: 'City',
      fieldType: FormFieldType.STRING,
    },
  });
  counts = Object.fromEntries(groups.map(group => [group.displayName, group.totalCount]));
  return null;
}

const group = (name: string, totalCount: number): Record<string, unknown> => ({
  groupKey: name.toLowerCase(),
  displayName: name,
  totalCount,
  stages: { Open: totalCount },
  statuses: {},
});
const ticket = (city: string): Record<string, unknown> => ({
  id: 't1',
  workspaceId: 'w1',
  boardId: 'b1',
  projectId: 'p1',
  stageName: 'Open',
  createdAt: 1,
  tags: [],
  roleAssignments: [],
  formFieldValues: { city },
});
const move = (from: string, to: string): Record<string, unknown> => ({
  operation: 'update',
  ticket: ticket(to),
  previousTicket: ticket(from),
  timestamp: 'now',
});
const send = (event: unknown): void => mocks.handlers.get('ticket_counts_room_updated')?.(event);
const settle = (): Promise<void> =>
  act(async () => void (await new Promise(r => setTimeout(r, 20))));
const open = (event: unknown): unknown => JSON.parse(JSON.stringify(event).replaceAll('ENC:', ''));

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.getKanbanCounts
    .mockReset()
    .mockResolvedValue({ groups: [group('Delhi', 1), group('Pune', 2)] });
  mocks.decryptSocketPayload.mockReset().mockImplementation(event => Promise.resolve(open(event)));
  root = createRoot(document.createElement('div'));
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Board />
      </QueryClientProvider>,
    ),
  );
  await settle();
  expect(counts).toEqual({ Delhi: 1, Pune: 2 });
});

afterEach(() => act(() => root.unmount()));

it.each([
  ['readable', 'Pune', 'Delhi'],
  ['encrypted', 'ENC:Pune', 'ENC:Delhi'],
])('moves the count for a %s text value', async (_name, from, to) => {
  send(move(from, to));
  await settle();
  expect(counts).toEqual({ Delhi: 2, Pune: 1 });
});

it('applies events in the order they came, even when an earlier one decrypts slower', async () => {
  let finishFirst = (): void => undefined;
  mocks.decryptSocketPayload.mockImplementationOnce(
    event => new Promise(resolve => (finishFirst = (): void => resolve(open(event)))),
  );
  send(move('ENC:Pune', 'ENC:Agra'));
  send(move('ENC:Agra', 'ENC:Delhi'));
  await settle();
  expect(counts).toEqual({ Delhi: 1, Pune: 2 });
  finishFirst();
  await settle();
  expect(counts).toEqual({ Delhi: 2, Pune: 1 });
});

it('loads the counts again when an event cannot be decrypted', async () => {
  mocks.decryptSocketPayload.mockRejectedValueOnce(new Error('no key'));
  mocks.getKanbanCounts.mockResolvedValue({ groups: [group('Delhi', 2), group('Pune', 1)] });
  send(move('ENC:Pune', 'ENC:Delhi'));
  await settle();
  expect(mocks.getKanbanCounts).toHaveBeenCalledTimes(2);
  expect(counts).toEqual({ Delhi: 2, Pune: 1 });
});
