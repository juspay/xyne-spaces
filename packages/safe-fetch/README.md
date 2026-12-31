# @xyne/safe-fetch

The way a request leaves a service, with SSRF protection.

```ts
const { safeFetchExternal, safeFetchInternal, assertExternalUrl } = createSafeFetch({
  proxyUrl: 'http://proxy.internal:3128',
  noProxy: ['storage.googleapis.com'],
  services: { vespaQuery: { url: 'http://vespa:8080' } },
});

await safeFetchInternal('vespaQuery', '/search/', { method: 'POST', body });
await safeFetchExternal('https://api.github.com/repos/o/r', { timeoutMs: 10_000 });
await assertExternalUrl(userSuppliedUrl); // another component sends the request
```

The package reads no environment variables: each app passes its settings in.

| Option of a call | Default |
| --- | --- |
| `timeoutMs` | none (undici's own header and body timeouts apply) |
| `maxResponseBytes` | none |
| `maxRedirects` (external only) | 0: the 3xx is returned |
| `profile: 'streaming'` | off: turns off undici's header and body timeouts |

Limits: requests made inside vendor SDKs do not pass through here; through a proxy, the proxy is
what holds the connection to a public address, so it must refuse private ones.
