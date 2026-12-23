import XYNE_CAPTURE_RUNTIME_CODE from './xyneCaptureRuntime.source.ts?raw';
import { SANDPACK_ENTRY, toModuleSpecifier, toSandpackFiles } from './ReactArtifact.utils';
import type { ReactArtifactPayload } from './ReactArtifact.types';

export const XYNE_CAPTURE_RUNTIME_PATH = '/lib/xyne-capture.ts';
export const XYNE_CAPTURE_ENTRY = '/xyne-capture-entry.tsx';
const SCREENSHOT_PACKAGE = 'modern-screenshot';

export const CAPTURE_DEPENDENCIES: Record<string, string> = { [SCREENSHOT_PACKAGE]: '4.7.0' };

export function toCaptureFiles(
  payload: ReactArtifactPayload,
): Record<string, { code: string; active?: boolean; hidden?: boolean }> {
  return {
    ...toSandpackFiles(payload),
    [XYNE_CAPTURE_RUNTIME_PATH]: { code: XYNE_CAPTURE_RUNTIME_CODE, hidden: true },
    [XYNE_CAPTURE_ENTRY]: {
      code: [
        `import '${toModuleSpecifier(XYNE_CAPTURE_RUNTIME_PATH)}';`,
        `import '${toModuleSpecifier(SANDPACK_ENTRY)}';`,
        '',
      ].join('\n'),
      hidden: true,
    },
  };
}

export function pngFromDataUrl(dataUrl: string): Blob | null {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match?.[1]) return null;
  const binary = atob(match[1]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: 'image/png' });
}
