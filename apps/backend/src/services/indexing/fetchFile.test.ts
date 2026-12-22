const computeCanvasPermissions = jest.fn();
const fetchDataBySchema = jest.fn();
const mapFilePartsBySubApp = jest.fn();

jest.mock('@/zero/vespa-injection/core/mapper', () => ({ computeCanvasPermissions, fetchDataBySchema, mapFilePartsBySubApp }));

import type { IndexJob } from '@xyne/orchestrator';
import { SubApp, fileSchema } from '@/vespa/src/types';
import { fetchFile } from './fetchFile';

const permissionsJob = {
  schema: fileSchema,
  jobType: 'update',
  docId: 'canvas-1',
  workspaceId: 'ws-1',
  app: SubApp.CANVAS,
  fields: ['permissions'],
  priority: 5,
} as IndexJob;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('canvas permissions update', () => {
  it('reads the canvas before computing its access list', async () => {
    fetchDataBySchema.mockResolvedValue({ id: 'canvas-1', workspaceId: 'ws-1' });
    computeCanvasPermissions.mockResolvedValue(['u-1', 'u-2']);

    expect(await fetchFile(permissionsJob)).toEqual({ doc: { permissions: ['u-1', 'u-2'] } });
    expect(fetchDataBySchema).toHaveBeenCalledWith(fileSchema, 'canvas-1', SubApp.CANVAS);
  });

  it('finds no document when the canvas is not there to read', async () => {
    fetchDataBySchema.mockResolvedValue(null);

    expect(await fetchFile(permissionsJob)).toBeNull();
    expect(computeCanvasPermissions).not.toHaveBeenCalled();
  });
});
