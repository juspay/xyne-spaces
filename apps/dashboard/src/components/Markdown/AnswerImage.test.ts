import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../config', () => ({ API_BASE_URL: 'https://api.spaces.example/api' }));
vi.mock('../../services/claw/clawRequest', () => ({ CLAW_API_BASE: '/claw' }));

const page = 'https://spaces.example/ws1/ai';

beforeAll(() => {
  vi.stubGlobal('window', { location: new URL(page) });
});
afterAll(() => vi.unstubAllGlobals());

const { isOwnImageSrc } = await import('./AnswerImage');

describe('isOwnImageSrc', () => {
  it.each([
    ['a relative path', '/claw/api/v1/attachments/a.png'],
    ['this page', 'https://spaces.example/files/a.png'],
    ['the API origin', 'https://api.spaces.example/api/files/a.png'],
    ['an inline image', 'data:image/png;base64,AAAA'],
    ['a blob', 'blob:https://spaces.example/1234'],
  ])('loads %s', (_label, src) => {
    expect(isOwnImageSrc(src)).toBe(true);
  });

  it.each([
    ['another site', 'https://attacker.example/x.png?d=secret'],
    ['a look-alike host', 'https://spaces.example.attacker.example/x.png'],
    ['protocol-relative', '//attacker.example/x.png'],
    ['plain http on our host name elsewhere', 'http://spaces.example:8080/x.png'],
    ['javascript', 'javascript:alert(1)'],
    ['a non-image data URL', 'data:text/html,<b>x</b>'],
    ['nothing', undefined],
  ])('does not load %s', (_label, src) => {
    expect(isOwnImageSrc(src)).toBe(false);
  });
});
