import { describe, expect, it } from 'vitest';
import { desktopAttachmentsBodyHeight, fileGridHeight } from './attachmentsHeight';

const MEASURED_WIDTH = 408;
const image = (width?: number, height?: number) => ({ mimetype: 'image/png', width, height });
const video = (width?: number, height?: number) => ({ mimetype: 'video/webm', width, height });
const file = { mimetype: 'application/pdf' };
const audio = { mimetype: 'audio/mpeg' };

describe('desktop attachment heights match what the app renders at 408px', () => {
  it('scales a single image tile to the content width', () => {
    expect(desktopAttachmentsBodyHeight([image(720, 420)], MEASURED_WIDTH)).toBe(238);
    expect(desktopAttachmentsBodyHeight([image(1280, 860)], MEASURED_WIDTH)).toBe(275);
  });

  it('wraps grouped image tiles into rows', () => {
    const six = [
      image(3456, 580),
      image(684, 1412),
      image(2048, 1622),
      image(2526, 1492),
      image(2298, 2104),
      image(3456, 2086),
    ];
    expect(desktopAttachmentsBodyHeight(six, 480 - 72)).toBe(972);
    expect(desktopAttachmentsBodyHeight([image(), image(), file, file], MEASURED_WIDTH)).toBe(444);
  });

  it('sizes a video row from its ratio', () => {
    expect(desktopAttachmentsBodyHeight([video()], MEASURED_WIDTH)).toBe(230);
    expect(desktopAttachmentsBodyHeight([video(360, 720), video(1280, 640)], MEASURED_WIDTH)).toBe(
      204 + 8 + 360,
    );
  });

  it('stacks audio cards and the file grid', () => {
    expect(desktopAttachmentsBodyHeight([audio], MEASURED_WIDTH)).toBe(68);
    expect(fileGridHeight(9, MEASURED_WIDTH)).toBe(292);
    expect(fileGridHeight(1, MEASURED_WIDTH)).toBe(52);
  });

  it('fits more file chips per row on a wider pane, up to the grid cap', () => {
    expect(fileGridHeight(3, 640)).toBe(52);
    expect(fileGridHeight(3, 2000)).toBe(52);
    expect(fileGridHeight(4, 2000)).toBe(112);
    expect(fileGridHeight(0, 640)).toBe(0);
  });
});
