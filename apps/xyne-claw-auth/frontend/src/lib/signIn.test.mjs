import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { endSession, finishSignIn, startSignIn, takeSignInReturn } from "./signIn.ts";

const store = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};
let calls;
const at = (url) => {
  const { origin, pathname, search, hash } = new URL(url);
  window.location = { origin, pathname, search, hash };
};
const address = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;
/** `fetch` answering each path with the next of its statuses. */
const answers = (byPath) => {
  globalThis.fetch = async (url, init) => {
    calls.push([init.method ?? "GET", url, init.headers["x-device-id"], init.body]);
    const status = byPath[url.split("/").pop()].shift();
    if (!status) throw new TypeError("offline");
    return new Response("{}", { status });
  };
};

beforeEach(() => {
  calls = [];
  globalThis.window = { sessionStorage: store(), localStorage: store(), history: { replaceState: (_s, _t, url) => at(new URL(url, "https://app.test").href) } };
});

const PAGE = "https://app.test/claw/v3/design/shared";

test("the login is sent back to the bare page; its query and fragment return with this tab", () => {
  at(`${PAGE}?view=full#share`);
  assert.equal(startSignIn(), PAGE);
  at(`${PAGE}?success=true&workspaces=${encodeURIComponent(JSON.stringify([{ id: "w1", name: "One" }, { id: "w2", name: "Two" }]))}`);
  assert.deepEqual(takeSignInReturn(), { workspaceId: "w1" });
  assert.equal(address(), "/claw/v3/design/shared?view=full#share");
});

test("a login with one workspace finishes in it", () => {
  at(PAGE);
  startSignIn();
  at(`${PAGE}?success=true&autoLoginWorkspace=w9`);
  assert.deepEqual(takeSignInReturn(), { workspaceId: "w9" });
});

test("a login this tab didn't start, or long ago, or elsewhere, is not finished", () => {
  const back = `${PAGE}?success=true&autoLoginWorkspace=w9`;
  at(back);
  assert.match(takeSignInReturn().error, /couldn't be finished here/);
  assert.equal(address(), "/claw/v3/design/shared");

  at("https://app.test/claw/v3/home");
  startSignIn();
  at(back);
  assert.ok(takeSignInReturn().error);

  at(PAGE);
  startSignIn();
  const now = Date.now;
  Date.now = () => now() + 11 * 60_000;
  at(back);
  assert.ok(takeSignInReturn().error);
  Date.now = now;
});

test("without tab storage, or without a workspace, the login says it couldn't be finished", () => {
  at(PAGE);
  startSignIn();
  at(`${PAGE}?success=true&workspaces=[]`);
  assert.ok(takeSignInReturn().error);

  const blocked = () => { throw new Error("blocked"); };
  window.sessionStorage = { getItem: blocked, setItem: blocked, removeItem: blocked };
  at(PAGE);
  startSignIn();
  at(`${PAGE}?success=true&autoLoginWorkspace=w9`);
  assert.ok(takeSignInReturn().error);
  assert.equal(address(), "/claw/v3/design/shared");
});

test("without tab storage a refused login shows its message, and other addresses stay as they are", () => {
  const blocked = () => { throw new Error("blocked"); };
  window.sessionStorage = { getItem: blocked, setItem: blocked, removeItem: blocked };
  at(`${PAGE}?error=access_denied&message=Not%20allowed`);
  assert.deepEqual(takeSignInReturn(), { error: "Not allowed" });
  assert.equal(address(), "/claw/v3/design/shared");
  at("https://app.test/claw/v3/mcp?error=denied&connected=x");
  assert.equal(takeSignInReturn(), null);

  window.sessionStorage = store();
  at(`${PAGE}?error=access_denied&message=Not%20allowed`);
  assert.equal(takeSignInReturn(), null);
});

test("a login is finished once", () => {
  at(PAGE);
  startSignIn();
  at(`${PAGE}?success=true&autoLoginWorkspace=w9`);
  takeSignInReturn();
  at(`${PAGE}?success=true&autoLoginWorkspace=w8`);
  assert.ok(takeSignInReturn().error);
});

test("a refused login puts the page back and other addresses stay as they are", () => {
  at(`${PAGE}#share`);
  startSignIn();
  at(`${PAGE}?error=access_denied&message=Not%20allowed`);
  assert.deepEqual(takeSignInReturn(), { error: "Not allowed" });
  assert.equal(address(), "/claw/v3/design/shared#share");

  at("https://app.test/claw/v3/mcp?error=denied&connected=x");
  assert.equal(takeSignInReturn(), null);
  assert.equal(address(), "/claw/v3/mcp?error=denied&connected=x");
});

test("finishing names the workspace and this browser's device key, the same each time", async () => {
  answers({ "login-workspace": [200, 200] });
  await finishSignIn("/api/auth", "w1");
  await finishSignIn("/api/auth", "w1");
  assert.deepEqual(calls[0], ["POST", "/api/auth/login-workspace", window.localStorage.getItem("xd"), JSON.stringify({ workspaceId: "w1" })]);
  assert.deepEqual(calls[1], calls[0]);
  assert.match(calls[0][2], /^[0-9a-f-]{36}$/);
  answers({ "login-workspace": [403] });
  await assert.rejects(finishSignIn("/api/auth", "w1"));
});

test("the session counts as ended only when the server says so", async () => {
  const cases = [
    [{ logout: [200] }, true],
    [{ logout: [401, 200], "refresh-session": [200] }, true],
    [{ logout: [401], "refresh-session": [401] }, true],
    [{ logout: [401], "refresh-session": [403] }, true],
    [{ logout: [401], "refresh-session": [503] }, false],
    [{ logout: [401, 500], "refresh-session": [200] }, false],
    [{ logout: [500] }, false],
    [{ logout: [] }, false],
  ];
  for (const [byPath, over] of cases) {
    answers(structuredClone(byPath));
    calls = [];
    assert.equal(await endSession("/api/auth"), over, JSON.stringify(byPath));
    // Without `signOut`: other devices' approvals stay.
    const logouts = calls.filter(([, url]) => url.endsWith("/logout"));
    assert.ok(logouts.length > 0 && logouts.every(([, , , body]) => body === "{}"));
  }
  // In the desktop app's panel a missing login cookie says nothing about the session.
  answers({ logout: [401], "refresh-session": [401] });
  assert.equal(await endSession("/api/auth", false), false);
});
