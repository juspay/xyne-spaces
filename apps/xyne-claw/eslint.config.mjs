import tseslint from "typescript-eslint";

const SSRF_SAFE_FETCH_MESSAGE =
  "Raw fetch is not SSRF-safe: use internalFetch() for configured services, callbackFetch() for a run's progress or callback URL, providerFetch() for a fixed provider API, or publicFetch()/safeFetch() for any URL a user, agent or stored config can influence (src/safe-fetch.ts)";

const languageOptions = {
  parser: tseslint.parser,
  parserOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
  },
};

export default [
  {
    ignores: ["dist/**", "**/*.test.ts", "**/*.spec.ts", "**/__tests__/**", "test/**", "**/node_modules/**", "*-skills/**", "skills/**", "infra/**"],
  },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    languageOptions,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          // A raw HTTP client under another name skips the fetch rules below (an import is a
          // local binding, not the global). undici's Agent/EnvHttpProxyAgent stay allowed.
          paths: [
            { name: "undici", importNames: ["default", "fetch", "request", "stream", "pipeline", "Client", "Pool"], message: SSRF_SAFE_FETCH_MESSAGE },
            ...["http", "https", "node:http", "node:https"].map((name) => ({ name, importNames: ["request", "get", "default"], message: SSRF_SAFE_FETCH_MESSAGE })),
            { name: "node-fetch", message: SSRF_SAFE_FETCH_MESSAGE },
            { name: "axios", message: SSRF_SAFE_FETCH_MESSAGE },
          ],
        },
      ],
      // The same clients loaded at run time: `await import("undici")`.
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportExpression[source.value=/^(undici|node-fetch|axios|(node:)?https?)$/]",
          message: SSRF_SAFE_FETCH_MESSAGE,
        },
      ],
    },
  },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    languageOptions,
    rules: {
      // SSRF: every outbound HTTP call goes through src/safe-fetch.ts, which names what it
      // calls (a configured service, a callback origin, a provider's host) or checks the
      // address before connecting.
      "no-restricted-globals": ["error", { name: "fetch", message: SSRF_SAFE_FETCH_MESSAGE }],
      "no-restricted-properties": [
        "error",
        { object: "globalThis", property: "fetch", message: SSRF_SAFE_FETCH_MESSAGE },
        { object: "global", property: "fetch", message: SSRF_SAFE_FETCH_MESSAGE },
      ],
    },
  },
  {
    files: ["src/safe-fetch.ts"],
    rules: {
      "no-restricted-globals": "off",
    },
  },
];
