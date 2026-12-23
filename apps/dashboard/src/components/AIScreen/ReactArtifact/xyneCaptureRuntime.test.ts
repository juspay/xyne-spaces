// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../services/clients/apiClient', () => ({ apiInstance: {} }));
vi.mock('../../../services/claw/artifactAppsService', () => ({ artifactAppPayloadUrl: vi.fn() }));
vi.mock('../../../services/claw/clawRequest', () => ({ clawRequest: vi.fn() }));
import { SANDPACK_ENTRY } from './ReactArtifact.utils';
import type { ReactArtifactPayload } from './ReactArtifact.types';
import {
  XYNE_CAPTURE_ENTRY,
  XYNE_CAPTURE_RUNTIME_PATH,
  pngFromDataUrl,
  toCaptureFiles,
} from './xyneCaptureRuntime';

const payload: ReactArtifactPayload = {
  version: 1,
  title: 'Board',
  entry: '/App.tsx',
  template: 'react-ts',
  files: [{ path: '/App.tsx', content: 'export default function App() { return null; }' }],
  dependencies: {},
  dataRequirements: [],
};

describe('toCaptureFiles', () => {
  it('adds the hidden capture runtime and an entry that loads it before the app', () => {
    const files = toCaptureFiles(payload);
    expect(files['/App.tsx']).toBeDefined();
    expect(files[SANDPACK_ENTRY]).toBeDefined();
    expect(files[XYNE_CAPTURE_RUNTIME_PATH]).toMatchObject({ hidden: true });
    expect(files[XYNE_CAPTURE_RUNTIME_PATH]?.code).toContain('capture-result');
    const entry = files[XYNE_CAPTURE_ENTRY]?.code.split('\n').filter(Boolean);
    expect(entry).toEqual(["import './lib/xyne-capture';", "import './index';"]);
  });
});

describe('pngFromDataUrl', () => {
  it('turns a PNG data URL into PNG bytes', async () => {
    const blob = pngFromDataUrl('data:image/png;base64,iVBORw0KGgo=');
    expect(blob?.type).toBe('image/png');
    expect([...new Uint8Array(await blob!.arrayBuffer())]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  });

  it('refuses anything that is not a PNG data URL', () => {
    expect(pngFromDataUrl('data:image/jpeg;base64,AAAA')).toBeNull();
    expect(pngFromDataUrl('https://example.com/a.png')).toBeNull();
    expect(pngFromDataUrl('data:image/png;base64,')).toBeNull();
  });
});
