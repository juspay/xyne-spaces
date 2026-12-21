import tseslint from "typescript-eslint";
import acl from "./eslint-rules/acl.mjs";

const slackFiles = ["src/surfaces/slack/**/*.ts"];

const SSRF_SAFE_FETCH_MESSAGE =
  "Raw fetch is not SSRF-safe: use safeFetch() for any URL a user, agent or stored config can influence, internalFetch() for configured internal origins, or providerFetch() for a fixed provider API (lib/safe-fetch.ts)";

// claw-auth never opens a person's MCP connection (lib/mcp-credential-vault.ts): only the data
// plane does, on the person's proof. No opener may come back, and no MCP row may be decrypted
// with claw-auth's own key.
const NO_MCP_OPEN = [
  {
    selector: "Identifier[name='openMcpCredentials']",
    message: "claw-auth never opens an MCP connection: name it by handle and let the data plane open it (lib/mcp-connection-relay.ts)",
  },
  {
    selector: "CallExpression[callee.name='decrypt'] > MemberExpression.arguments[property.name='encryptedCreds']",
    message: "claw-auth never decrypts an MCP connection with its own key",
  },
];

export default [
  {
    ignores: ["dist/**", "**/*.test.ts", "**/*.spec.ts", "**/__tests__/**"],
  },
  {
    // xyne-claw-mcp-common is the MCP service's own code (launch policy, connector tool
    // handlers that call vendor APIs). What claw-auth shares with it lives in
    // xyne-claw-shared/mcp/*.
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          // A raw HTTP client under another name skips the fetch rules below (an import is a
          // local binding, not the global). undici's Agent/EnvHttpProxyAgent stay allowed.
          paths: [
            { name: "undici", importNames: ["fetch", "request", "stream", "pipeline"], message: SSRF_SAFE_FETCH_MESSAGE },
            { name: "node-fetch", message: SSRF_SAFE_FETCH_MESSAGE },
            { name: "axios", message: SSRF_SAFE_FETCH_MESSAGE },
          ],
          patterns: [
            {
              group: ["xyne-claw-mcp-common", "xyne-claw-mcp-common/*"],
              message: "claw-auth does not depend on xyne-claw-mcp-common: use xyne-claw-shared/mcp/*",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // SSRF: every outbound HTTP call goes through lib/safe-fetch.ts, which
      // resolves DNS once, blocks private/loopback/metadata addresses, pins the
      // connection and re-validates redirects. Pre-existing raw calls are
      // tracked in eslint-suppressions.json and may only shrink.
      "no-restricted-globals": ["error", { name: "fetch", message: SSRF_SAFE_FETCH_MESSAGE }],
      "no-restricted-properties": [
        "error",
        { object: "globalThis", property: "fetch", message: SSRF_SAFE_FETCH_MESSAGE },
      ],
      "no-restricted-syntax": ["error", ...NO_MCP_OPEN],
    },
  },
  {
    files: ["scripts/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    rules: {
      "no-restricted-syntax": ["error", ...NO_MCP_OPEN],
    },
  },
  {
    // Every route declares who may call it (src/acl/guard.ts, eslint-rules/acl.mjs). Exempt: only
    // the routers that are not mounted (their mounts are commented out in src/http/routes.ts), by
    // file and router name. Each needs guards before it is mounted again; acl/coverage.test.ts
    // fails if it is mounted without. This list may only shrink.
    files: ["src/**/*.ts"],
    plugins: { acl },
    rules: {
      "acl/route-needs-guard": ["error", {
        unmountedRouters: [
          "src/routes/chain-workflows.ts#router",
          "src/routes/evals/folders.ts#router",
          "src/routes/evals/generations.ts#router",
          "src/routes/evals/import.ts#router",
          "src/routes/evals/index.ts#router",
          "src/routes/evals/judging.ts#router",
          "src/routes/experiments-internal.ts#experimentsInternalRouter",
          "src/routes/proactive-inbox.ts#proactiveInboxRouter",
          "src/routes/proactive-inbox.ts#gmailPushRouter",
          "src/routes/gateways.ts#router",
          "src/routes/entity-extraction.ts#router",
          "src/routes/admin-sandbox-repos.ts#adminSandboxReposRouter",
          "src/routes/gateway-registry-ui.ts#router",
          "src/routes/artifact-app-storage.ts#artifactAppStorageRouter",
          "src/routes/awakening.ts#awakeningRouter",
          "src/mcpgateway/routes/index.ts#router",
          "src/routes/xyne-colleague-config.ts#adminXyneColleagueRouter",
          "src/surfaces/messaging/connect.ts#connectRouter",
          "src/surfaces/messaging/routes/webhook.ts#webhookRouter",
          "src/surfaces/messaging/hosted-files.ts#hostedFilesRouter",
          "src/surfaces/messaging/routes/accounts.ts#router",
          "src/surfaces/messaging/routes/numbers.ts#router",
        ],
      }],
    },
  },
  {
    files: ["src/lib/safe-fetch.ts"],
    rules: {
      "no-restricted-globals": "off",
    },
  },
  {
    files: slackFiles,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      // ONE-DOOR HTTP: centralizing Slack Web API traffic in slackApi() keeps
      // authentication, timeouts, envelope checks, and typed failures consistent.
      "no-restricted-globals": [
        "error",
        {
          name: "fetch",
          message:
            "fetch() is only allowed in api.ts/client.ts — every Slack Web API call goes through slackApi()",
        },
      ],

      // NO ENV OUTSIDE CONFIG: one accessor owns the legacy environment fallback
      // so its retirement is explicit and request handlers cannot grow new env reads.
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "env",
          message:
            "NO ENV OUTSIDE CONFIG: read Slack environment values through const.ts accessors",
        },
        { object: "globalThis", property: "fetch", message: SSRF_SAFE_FETCH_MESSAGE },
      ],

      // NO MAGIC TENANT SENTINEL and NO ERROR-STRING MATCHING: named domain
      // values and typed SlackApiError codes keep branches refactor-safe.
      "no-restricted-syntax": [
        "error",
        ...NO_MCP_OPEN,
        {
          selector: "Property[key.name='surfaceTenantId'][value.value='']",
          message:
            "NO MAGIC TENANT SENTINEL: use ORG_LEVEL_TENANT_ID instead of an empty string",
        },
        {
          selector:
            "CallExpression[callee.property.name=/includes|startsWith/][callee.object.property.name='message']",
          message: "branch on SlackApiError.code, not error message text",
        },
      ],

      // STANDARD HYGIENE — no-console: the module logger preserves structured
      // context and production routing that direct console output would bypass.
      "no-console": "error",

      // STANDARD HYGIENE — eqeqeq: strict equality avoids coercion-dependent
      // authorization and tenant-routing behavior.
      eqeqeq: ["error", "always"],

      // STANDARD HYGIENE — no-unused-vars: dead bindings hide stale logic, while
      // leading underscores explicitly document intentionally unused parameters.
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],

      // STANDARD HYGIENE — prefer-const: immutable bindings make state changes
      // within asynchronous Slack request flows easier to audit.
      "prefer-const": "error",
    },
  },
];
