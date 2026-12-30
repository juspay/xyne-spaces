import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appFrameKey, appFrameUrl, SANDPACK_BUNDLER_VERSION } from './appFrameUrl';

const hostOf = (url: string): string => new URL(url).hostname;

describe('appFrameUrl', () => {
  it('gives each app its own origin', async () => {
    const first = await appFrameUrl(appFrameKey({ savedAppId: 'app-1', attachmentId: '' }));
    const second = await appFrameUrl(appFrameKey({ savedAppId: 'app-2', attachmentId: '' }));
    expect(new URL(first).origin).not.toBe(new URL(second).origin);
  });

  it('gives the same app the same origin wherever it opens', async () => {
    const inCard = await appFrameUrl(appFrameKey({ savedAppId: 'app-1', attachmentId: '' }));
    const inPanel = await appFrameUrl(appFrameKey({ savedAppId: 'app-1', attachmentId: 'att-9' }));
    expect(inPanel).toBe(inCard);
  });

  it('keeps an unsaved artifact apart from an app with the same id', async () => {
    const saved = await appFrameUrl(appFrameKey({ savedAppId: 'x1', attachmentId: '' }));
    const unsaved = await appFrameUrl(appFrameKey({ attachmentId: 'x1' }));
    expect(unsaved).not.toBe(saved);
  });

  it('builds a valid https bundler address that does not carry the app id', async () => {
    const url = await appFrameUrl(
      appFrameKey({ savedAppId: 'App_ID.With/Odd Chars', attachmentId: '' }),
    );
    const host = hostOf(url);
    const [label] = host.split('.');
    expect(new URL(url).protocol).toBe('https:');
    expect(host.endsWith('.codesandbox.io')).toBe(true);
    const version = SANDPACK_BUNDLER_VERSION.replace(/\./g, '-');
    expect(label).toMatch(new RegExp(`^${version}-[0-9a-f]{32}-sandpack$`));
    expect(label!.length).toBeLessThanOrEqual(63);
    expect(url.toLowerCase()).not.toContain('app_id');
  });

  it('matches the bundler version of the installed Sandpack client', () => {
    const fromReact = createRequire(
      createRequire(import.meta.url).resolve('@codesandbox/sandpack-react'),
    );
    const clientEntry = fromReact.resolve('@codesandbox/sandpack-client');
    const pkg = JSON.parse(
      readFileSync(join(dirname(clientEntry), '..', 'package.json'), 'utf8'),
    ) as {
      version: string;
    };
    expect(SANDPACK_BUNDLER_VERSION).toBe(pkg.version);
  });
});
