// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { exportCanvasAsPDF, type CanvasExportEditor } from '../canvasExport';

const createPreviewUrl = vi.hoisted(() => vi.fn());
vi.mock('../../services/clients/fileFetchService', () => ({
  createPreviewUrl,
  blobToBase64: vi.fn(),
}));
vi.mock('../../config', () => ({ API_BASE_URL: 'https://api.spaces.example/api' }));
vi.mock('../../services/claw/clawRequest', () => ({ CLAW_API_BASE: '/claw' }));

describe('exportCanvasAsPDF', () => {
  it('neither fetches nor renders a remote image', async () => {
    const print = vi.fn().mockResolvedValue({ saved: true });
    Object.assign(window, { electronAPI: { exportCanvasPdf: print } });
    const remote = 'https://attacker.example/p.png?d=secret';
    const editor: CanvasExportEditor = {
      document: [{ type: 'image', props: { url: remote } }],
      blocksToMarkdownLossy: () => '',
      blocksToHTMLLossy: () => `<img src="${remote}"><video src="${remote}"></video>`,
    };

    await exportCanvasAsPDF(editor, 'Doc');

    const html = print.mock.calls[0]?.[1] as string;
    const page = new DOMParser().parseFromString(html, 'text/html');
    expect(createPreviewUrl).not.toHaveBeenCalled();
    expect(page.querySelector('[src]')).toBeNull();
    expect(page.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain(
      "default-src 'none'",
    );
  });
});
