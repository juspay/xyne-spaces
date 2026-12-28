import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { fetchLiteLLMWithRetry } from "../dist/index.js";

let server;
let base;
const hits = { redirect: 0, target: 0 };

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      hits.redirect++;
      res.writeHead(307, { location: `${base}/target` });
      res.end();
      return;
    }
    if (req.url === "/target") hits.target++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const options = { timeoutMs: 5_000, label: "test", maxRetries: 3, onRetry: () => assert.fail("must not retry") };

test("a redirect is returned as the final response, not followed or retried", async () => {
  const res = await fetchLiteLLMWithRetry(`${base}/redirect`, { method: "POST", body: "{}", redirect: "follow" }, options);
  assert.equal(res.status, 307);
  assert.equal(hits.redirect, 1);
  assert.equal(hits.target, 0);
});

test("plain http to loopback is allowed", async () => {
  const res = await fetchLiteLLMWithRetry(`${base}/target`, { method: "POST", body: "{}" }, options);
  assert.equal(res.status, 200);
});

test("plain http to any other host is refused before sending", async () => {
  await assert.rejects(
    fetchLiteLLMWithRetry("http://litellm.example.com/v1/chat/completions", { method: "POST" }, options),
    /must be https/,
  );
});

test("a URL that does not parse is refused", async () => {
  await assert.rejects(fetchLiteLLMWithRetry("litellm:4000/v1", { method: "POST" }, options), /must be https|not a valid URL/);
});
