import tseslint from "typescript-eslint";
import { ssrfRules } from "./eslint-ssrf.mjs";

// SSRF: every outbound HTTP call goes through src/mcp/safe-fetch.ts (safeFetch for public or
// user-supplied URLs, configuredFetch for configured services, createStreamingFetch for
// long-lived connections) or src/mcp/outbound.ts (what the shared tools call). Only those two
// files may call fetch or undici directly.
const SSRF_SAFE_FETCH_MESSAGE =
  "Raw HTTP is not SSRF-safe: use serviceFetch, runCallbackFetch, providerFetch or publicFetch (src/mcp/outbound.ts), or safeFetch, connectionFetch or configuredFetch (src/mcp/safe-fetch.ts).";

export default [
  { ignores: ["**/*.test.ts", "**/__fixtures__/**", "**/__tests__/**"] },
  {
    files: ["src/**/*.ts"],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaVersion: "latest", sourceType: "module" } },
    plugins: { "@typescript-eslint": tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: ssrfRules(SSRF_SAFE_FETCH_MESSAGE),
  },
  { files: ["src/mcp/**/*.ts"], linterOptions: { reportUnusedDisableDirectives: "error" } },
  {
    files: ["src/mcp/safe-fetch.ts", "src/mcp/outbound.ts"],
    rules: { "no-restricted-globals": "off", "no-restricted-imports": "off" },
  },
];
