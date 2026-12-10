module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  plugins: ['@typescript-eslint', 'react-hooks', 'local-rules'],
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
    // Shared is client code. From @xyne/transform it may take only the helpers (@xyne/transform/utils/*:
    // the stored-content formats the clients parse to render); never the root, which brings the
    // compose builds, the extractors and their libraries into the client bundle.
    'no-restricted-imports': ['error', {
      paths: [{ name: '@xyne/transform', message: 'Import the helper you need from @xyne/transform/utils/<file>, never the package root.' }],
      patterns: [{ group: ['@xyne/transform/*', '!@xyne/transform/utils'], message: 'Shared may import only @xyne/transform/utils/*.' }],
    }],
    'local-rules/require-is-deleted-filter': 'error',
    'local-rules/form-entity-values-through-repository': ['error', {
      allowedFiles: ['src/zero/formsMutatorHelpers.ts'],
    }],
  },
};
