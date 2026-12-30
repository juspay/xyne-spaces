jest.mock('@/config/kmsSecrets', () => ({ getKmsSecrets: () => ({}) }));

const load = () => {
  let loaded: unknown;
  jest.isolateModules(() => {
    loaded = require('@/config/env');
  });
  return loaded;
};

describe('the renamed token keys', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it.each([
    ['TOKEN_SIGNING_KEY', /"TOKEN_SIGNING_KEY" was renamed: set USER_TOKEN_SIGNING_KEY and SCOPE_TOKEN_SIGNING_KEY/],
    ['TOKEN_VERIFY_KEY', /"TOKEN_VERIFY_KEY" was renamed: set USER_TOKEN_VERIFY_KEY and SCOPE_TOKEN_VERIFY_KEY/],
  ])('%s fails validation', (name, message) => {
    process.env[name] = 'a'.repeat(64);
    expect(load).toThrow(message);
  });
});
