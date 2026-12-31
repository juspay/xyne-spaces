import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';

interface GradleProperty {
  type: string;
  key: string;
  value: string;
}
interface PluginConfig {
  name: string;
  slug: string;
  _internal: { projectRoot: string };
  extra?: Record<string, unknown>;
  mods?: { android: Record<string, (config: unknown) => Promise<{ modResults: unknown }>> };
}
type Plugin = ((config: PluginConfig) => PluginConfig) & {
  patchAppBuildGradleForReleaseSigning: (contents: string) => string;
};

const load = createRequire(resolve(process.cwd(), 'package.json'));
const signing = load('./plugins/withAndroidReleaseSigning.cjs') as Plugin;
const integrity = load('./plugins/with-integrity-module-android/index.cjs') as Plugin;

const ENV_KEYS = [
  'LOTUS_RELEASE_STORE_PASSWORD',
  'LOTUS_RELEASE_KEY_PASSWORD',
  'LOTUS_INTEGRITY_LOCAL_BUILD',
];
const savedEnv = ENV_KEYS.map(key => [key, process.env[key]] as const);

async function runMod(
  plugin: Plugin,
  mod: string,
  modResults: unknown,
  extra: Record<string, unknown> = {},
): Promise<unknown> {
  const config = plugin({
    name: 'app',
    slug: 'app',
    _internal: { projectRoot: process.cwd() },
    extra,
  });
  const run = config.mods?.android[mod];
  assert.ok(run);
  const modRequest = { nextMod: (value: unknown) => value };
  return (await run({ ...config, modResults, modRequest })).modResults;
}

afterEach(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Android release signing passwords', () => {
  it('never writes them to gradle.properties and removes the ones already there', async () => {
    process.env['LOTUS_RELEASE_STORE_PASSWORD'] = 'from-env';
    process.env['LOTUS_RELEASE_KEY_PASSWORD'] = 'from-env';

    const properties = (await runMod(signing, 'gradleProperties', [
      { type: 'property', key: 'LOTUS_RELEASE_STORE_PASSWORD', value: 'left-over' },
      { type: 'property', key: 'LOTUS_RELEASE_KEY_ALIAS', value: 'alias' },
      { type: 'property', key: 'LOTUS_RELEASE_KEY_PASSWORD', value: 'left-over' },
    ])) as GradleProperty[];

    assert.doesNotMatch(JSON.stringify(properties), /PASSWORD|from-env|left-over/);
    assert.equal(properties.find(p => p.key === 'LOTUS_RELEASE_KEY_ALIAS')?.value, 'alias');
  });

  it('moves an older android project to the environment, once', () => {
    const older = `    signingConfigs {
        release {
            storePassword (findProperty('LOTUS_RELEASE_STORE_PASSWORD') ?: System.getenv('LOTUS_RELEASE_STORE_PASSWORD') ?: '')
            keyPassword (findProperty('LOTUS_RELEASE_KEY_PASSWORD') ?: System.getenv('LOTUS_RELEASE_KEY_PASSWORD') ?: '')
        }
    }
`;
    const patched = signing.patchAppBuildGradleForReleaseSigning(older);

    assert.doesNotMatch(patched, /findProperty\('LOTUS_RELEASE_\w+_PASSWORD'\)/);
    assert.match(patched, /storePassword \(System\.getenv\('LOTUS_RELEASE_STORE_PASSWORD'\)/);
    assert.match(patched, /keyPassword \(System\.getenv\('LOTUS_RELEASE_KEY_PASSWORD'\)/);
    assert.match(patched, /throw new GradleException/);
    assert.equal(signing.patchAppBuildGradleForReleaseSigning(patched), patched);
  });

  it('loads the env file for the scripts that call Gradle directly', () => {
    const { scripts } = load('./package.json') as { scripts: Record<string, string> };
    for (const script of Object.values(scripts).filter(value => /gradlew bundle/.test(value))) {
      assert.match(script, /node \.\.\/config\/loadLotusEnv\.cjs \.\/gradlew bundle/);
    }
  });
});

describe('Android integrity checks in store builds', () => {
  const gradle = {
    language: 'groovy',
    contents: `android {
    defaultConfig {
    }
    buildTypes {
        release {
        }
    }
}
`,
  };
  const protectedBuild = {
    appVariant: 'prod',
    lotusIntegrityEnforced: true,
    lotusIntegritySigningSha256: 'AB'.repeat(32),
    lotusIntegrityAllowedInstallers: 'com.android.vending',
  };
  const generate = async (extra: Record<string, unknown>): Promise<string> => {
    const { contents } = (await runMod(integrity, 'appBuildGradle', { ...gradle }, extra)) as {
      contents: string;
    };
    return contents;
  };
  const weakened = [
    { ...protectedBuild, lotusIntegrityEnforced: false },
    { ...protectedBuild, lotusIntegrityAllowedInstallers: '' },
    { ...protectedBuild, lotusIntegrityAllowedInstallers: ' , ' },
    { ...protectedBuild, appVariant: 'community', lotusIntegrityEnforced: false },
  ];

  it('keeps the default store build and the dev build working', async () => {
    delete process.env['LOTUS_INTEGRITY_LOCAL_BUILD'];

    assert.match(await generate(protectedBuild), /"INTEGRITY_ENFORCED", "true"/);
    assert.doesNotMatch(
      await generate({ appVariant: 'dev', lotusIntegrityEnforced: false }),
      /"INTEGRITY_ENFORCED", "true"/,
    );
  });

  it('refuses a weakened store build unless it is marked as local', async () => {
    for (const extra of weakened) {
      delete process.env['LOTUS_INTEGRITY_LOCAL_BUILD'];
      await assert.rejects(generate(extra), /LOTUS_INTEGRITY_LOCAL_BUILD=true/);

      process.env['LOTUS_INTEGRITY_LOCAL_BUILD'] = 'true';
      await assert.doesNotReject(generate(extra));
    }
  });

  it('refuses a store bundle from a project prepared with its checks off', async () => {
    process.env['LOTUS_INTEGRITY_LOCAL_BUILD'] = 'true';
    const refusal = /in \['bundleProdRelease', 'bundleCommunityRelease'\]/g;
    const count = (contents: string): number => contents.match(refusal)?.length ?? 0;
    const again = async (contents: string, extra: Record<string, unknown>): Promise<string> =>
      ((await runMod(integrity, 'appBuildGradle', { ...gradle, contents }, extra)) as typeof gradle)
        .contents;

    assert.equal(count(await generate(protectedBuild)), 0);
    for (const extra of [...weakened, { appVariant: 'dev', lotusIntegrityEnforced: false }]) {
      const off = await generate(extra);
      assert.equal(count(off), 1);
      assert.equal(count(await again(off, extra)), 1, 'added once');
      assert.equal(count(await again(off, protectedBuild)), 0, 'removed once the checks are on');
    }
  });
});
