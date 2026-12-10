import tseslint from "typescript-eslint";

// SSRF, for the MCP plumbing (src/mcp/): every outbound HTTP call goes through
// src/mcp/safe-fetch.ts (safeFetch for public or user-supplied URLs, configuredFetch for
// configured services, createStreamingFetch for long-lived connections). Only that file
// may call fetch or undici directly.
const SSRF_SAFE_FETCH_MESSAGE =
  "Raw fetch is not SSRF-safe: use safeFetch, connectionFetch or configuredFetch (xyne-claw-shared/mcp/safe-fetch).";

export default [
  { ignores: ["**/*.test.ts", "**/__fixtures__/**"] },
  {
    files: ["src/mcp/**/*.ts"],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaVersion: "latest", sourceType: "module" } },
    plugins: { "@typescript-eslint": tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "no-restricted-globals": ["error", { name: "fetch", message: SSRF_SAFE_FETCH_MESSAGE }],
      "no-restricted-properties": ["error", { object: "globalThis", property: "fetch", message: SSRF_SAFE_FETCH_MESSAGE }],
      "no-restricted-imports": ["error", {
        paths: [
          { name: "undici", message: SSRF_SAFE_FETCH_MESSAGE },
          { name: "node:http", importNames: ["request", "get"], message: SSRF_SAFE_FETCH_MESSAGE },
          { name: "node:https", importNames: ["request", "get"], message: SSRF_SAFE_FETCH_MESSAGE },
        ],
      }],
    },
  },
  {
    files: ["src/mcp/safe-fetch.ts"],
    rules: { "no-restricted-globals": "off", "no-restricted-imports": "off" },
  },
];
