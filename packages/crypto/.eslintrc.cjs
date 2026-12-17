module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  plugins: ['@typescript-eslint'],
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
  env: {
    browser: true,
    es2022: true,
    node: true,
  },
  rules: {
    'no-console': 'error',
    // Client code. From @xyne/transform it may take only the helpers (@xyne/transform/utils/*);
    // never the root, which brings the compose builds and extractors into the client bundle.
    'no-restricted-imports': ['error', {
      paths: [{ name: '@xyne/transform', message: 'Import the helper you need from @xyne/transform/utils/<file>, never the package root.' }],
      patterns: [{ group: ['@xyne/transform/*', '!@xyne/transform/utils'], message: 'Crypto may import only @xyne/transform/utils/*.' }],
    }],
  },
};
