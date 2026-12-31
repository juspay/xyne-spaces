// Lint exceptions are named here: eslint-disable comments have no effect.
import tseslint from "typescript-eslint";
import { ssrfRules } from "../../packages/xyne-claw-shared/eslint-ssrf.mjs";

const SSRF_SAFE_FETCH_MESSAGE =
  "Raw fetch is not SSRF-safe: use internalFetch() for configured services, callbackFetch() for a run's progress or callback URL, providerFetch() for a fixed provider API, or publicFetch()/safeFetch() for any URL a user, agent or stored config can influence (src/safe-fetch.ts); fetchGatewayLLM() for a model call with LiteLLM retries (src/gateway-llm.ts)";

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
    linterOptions: { noInlineConfig: true },
    // SSRF: every outbound HTTP call goes through src/safe-fetch.ts, which names what it
    // calls (a configured service, a callback origin, a provider's host) or checks the
    // address before connecting. The rules are shared with xyne-claw-shared, whose tools run
    // in this process.
    rules: ssrfRules(SSRF_SAFE_FETCH_MESSAGE),
  },
  {
    // Sets the process-wide undici dispatcher; sends nothing itself.
    files: ["src/http-dispatcher.ts"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    // The one importer of @xyne/litellm-client: it refuses any origin but LITELLM_URL's.
    files: ["src/gateway-llm.ts"],
    rules: { "no-restricted-imports": "off" },
  },
];
