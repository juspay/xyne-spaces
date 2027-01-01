import tseslint from "typescript-eslint";

// SSRF: every outbound HTTP call goes through xyne-claw-shared/mcp/safe-fetch (safeFetch
// for public or user-supplied URLs, configuredFetch for configured services,
// createStreamingFetch for MCP HTTP sessions). No direct fetch or undici here.
const SSRF_SAFE_FETCH_MESSAGE =
  "Raw fetch is not SSRF-safe: use safeFetch, connectionFetch or configuredFetch (xyne-claw-shared/mcp/safe-fetch).";

export default [
  { ignores: ["**/*.test.ts", "**/__fixtures__/**", "dist/**"] },
  {
    files: ["src/**/*.ts"],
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
          { name: "xyne-claw-shared", importNames: ["createUncheckedLogger", "logger"], message: "Use createLogger: it checks each value of a line." },
        ],
      }],
    },
  },
];
