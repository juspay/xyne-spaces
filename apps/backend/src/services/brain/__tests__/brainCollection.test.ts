const mockFolders = { findMany: jest.fn() };
jest.mock('@/database/client', () => ({ db: { collection: mockFolders } }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));

import { foldersOf } from '../brainCollection';

describe('foldersOf', () => {
  it('lists folders by path; one left behind in a deleted folder never takes the place of a real one', async () => {
    mockFolders.findMany.mockResolvedValue([
      { id: 'tasks', parentId: 'root', name: 'tasks' },
      { id: 'sources', parentId: 'root', name: 'sources' },
      { id: 'uploads', parentId: 'sources', name: 'uploads' },
      { id: 'left-behind', parentId: 'deleted-folder', name: 'tasks' },
      { id: 'under-it', parentId: 'left-behind', name: 'x' },
    ]);
    await expect(foldersOf({ id: 'root', ownerId: 'u1', workspaceId: 'w1' })).resolves.toEqual({
      tasks: 'tasks', sources: 'sources', 'sources/uploads': 'uploads',
    });
  });
});
