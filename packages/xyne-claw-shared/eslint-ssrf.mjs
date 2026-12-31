// The SSRF lint rules of the claw runtime, used by this package and by apps/xyne-claw: they
// run in one process, so they share one rule set. Every outbound HTTP call must go through a
// checked wrapper; this refuses the other ways to open a connection.
export function ssrfRules(message) {
  const clients = "undici|node-fetch|axios|got|ws|(node:)?(https?|http2|tls)|@modelcontextprotocol/sdk/client/(sse|streamableHttp|websocket)(\\.js)?";
  const isGlobal = "/^(globalThis|global)$/";
  return {
    "no-restricted-globals": ["error", ...["fetch", "WebSocket", "EventSource", "XMLHttpRequest"].map((name) => ({ name, message }))],
    "no-restricted-properties": [
      "error",
      ...["globalThis", "global"].flatMap((object) =>
        ["fetch", "WebSocket", "EventSource"].map((property) => ({ object, property, message }))),
    ],
    "no-restricted-imports": [
      "error",
      {
        // A client under another name skips the rules above (an import is a local binding, not
        // the global). node:http's createServer and node:net's isIP stay allowed.
        paths: [
          ...["undici", "node-fetch", "axios", "got", "ws", "http2", "node:http2", "tls", "node:tls"].map((name) => ({ name, message })),
          // Sends with its own undici client, out of these rules' sight: model calls go through
          // the runtime's gateway-llm.ts, which holds them to the gateway's origin.
          { name: "@xyne/litellm-client", message },
          ...["http", "https", "node:http", "node:https"].map((name) => ({ name, importNames: ["request", "get", "ClientRequest", "default"], message })),
          ...["net", "node:net"].map((name) => ({ name, importNames: ["connect", "createConnection", "Socket", "default"], message })),
        ],
        // An MCP client transport opens its own connections with the global fetch.
        patterns: [{ regex: "^@modelcontextprotocol/sdk/client/(sse|streamableHttp|websocket)(\\.js)?$", message }],
      },
    ],
    "no-restricted-syntax": [
      "error",
      // The same clients loaded at run time.
      { selector: `ImportExpression[source.value=/^(${clients.replaceAll("/", "\\/")})$/]`, message },
      { selector: `CallExpression[callee.type='CallExpression'][callee.callee.name='createRequire'][arguments.0.value=/^(${clients.replaceAll("/", "\\/")})$/]`, message },
      // The global object under another name.
      { selector: `VariableDeclarator[id.type='Identifier'][init.name=${isGlobal}]`, message },
      { selector: `MemberExpression[property.name=/^(fetch|WebSocket|EventSource)$/][object.type='TSAsExpression'][object.expression.name=${isGlobal}]`, message },
    ],
  };
}
