import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env["ENCRYPTION_KEY"] = "00".repeat(32);

/**
 * Just enough Redis for a challenge: strings, hashes, TTLs against Date.now()
 * (so fake timers expire keys), and MULTI returning [err, value] pairs.
 */
const fake = vi.hoisted(() => {
  const data = new Map<string, { value: string | Map<string, string>; expiresAt: number | null }>();
  const live = (key: string) => {
    const entry = data.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= Date.now()) data.delete(key);
    return data.get(key);
  };
  const hash = (key: string) => {
    const entry = live(key);
    if (entry) return entry.value as Map<string, string>;
    const value = new Map<string, string>();
    data.set(key, { value, expiresAt: null });
    return value;
  };
  const ops = {
    async incr(key: string) {
      const entry = live(key);
      const next = Number((entry?.value as string | undefined) ?? 0) + 1;
      data.set(key, { value: String(next), expiresAt: entry?.expiresAt ?? null });
      return next;
    },
    async expire(key: string, seconds: number) {
      const entry = live(key);
      if (!entry) return 0;
      entry.expiresAt = Date.now() + seconds * 1000;
      return 1;
    },
    async del(key: string) {
      return live(key) ? (data.delete(key), 1) : 0;
    },
    async hset(key: string, fields: Record<string, string>) {
      const h = hash(key);
      for (const [field, value] of Object.entries(fields)) h.set(field, value);
      return Object.keys(fields).length;
    },
    async hget(key: string, field: string) {
      return (live(key)?.value as Map<string, string> | undefined)?.get(field) ?? null;
    },
    async hdel(key: string, field: string) {
      const h = live(key)?.value;
      if (!(h instanceof Map) || !h.delete(field)) return 0;
      if (h.size === 0) data.delete(key);
      return 1;
    },
    async hgetall(key: string) {
      const h = live(key)?.value;
      return h instanceof Map ? Object.fromEntries(h) : {};
    },
    async get(key: string) {
      const v = live(key)?.value;
      return typeof v === "string" ? v : null;
    },
    async set(key: string, value: string, _ex?: string, seconds?: number) {
      data.set(key, { value, expiresAt: seconds ? Date.now() + seconds * 1000 : null });
      return "OK";
    },
    async ttl(key: string) {
      const entry = live(key);
      if (!entry) return -2;
      return entry.expiresAt === null ? -1 : Math.ceil((entry.expiresAt - Date.now()) / 1000);
    },
    async lpush(key: string, value: string) {
      const entry = live(key);
      const list = entry ? JSON.parse(entry.value as string) as string[] : [];
      list.unshift(value);
      data.set(key, { value: JSON.stringify(list), expiresAt: entry?.expiresAt ?? null });
      return list.length;
    },
    async hincrby(key: string, field: string, by: number) {
      const h = hash(key);
      const next = Number(h.get(field) ?? 0) + by;
      h.set(field, String(next));
      return next;
    },
  };
  type Op = keyof typeof ops;
  const multi = () => {
    const queued: Array<() => Promise<unknown>> = [];
    const chain: Record<string, unknown> = {
      async exec() {
        // All at once, as Redis runs a MULTI: nothing lands between its commands.
        const results = await Promise.all(queued.map((run) => run()));
        return results.map((value): [null, unknown] => [null, value]);
      },
    };
    for (const name of Object.keys(ops) as Op[]) {
      chain[name] = (...args: unknown[]) => {
        queued.push(() => (ops[name] as (...a: unknown[]) => Promise<unknown>)(...args));
        return chain;
      };
    }
    return chain;
  };
  return { data, client: { ...ops, multi } };
});
vi.mock("../../redis.js", () => ({ redisService: { getConnection: () => fake.client } }));
vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("./agent-tools.js", () => ({
  isRunning: (account: { config: { desiredState?: string; connState?: string } }) =>
    account.config.desiredState === "running" && account.config.connState !== "logged_out",
}));
const enqueueAndWait = vi.fn();
const waitForPush = vi.fn(async (): Promise<string | null> => null);
vi.mock("./delivery.js", () => ({ enqueueAndWait, waitForPush }));

type FakePlugin = {
  key: string;
  accountScope: "org" | "user";
  senderIdFromPhone?: (phone: string) => string | null;
  sendAuthCode?: () => Promise<unknown>;
};
let channels: FakePlugin[] = [];
let accountsByChannel: Record<string, unknown[]> = {};
vi.mock("./plugin.js", () => ({ listChannels: () => channels }));
vi.mock("./store.js", () => ({
  listOrgAccounts: async (key: string) => accountsByChannel[key] ?? [],
  toChannelAccount: (row: unknown) => row,
}));

const {
  CODE_TTL_S,
  CODES_PER_NUMBER,
  CODES_PER_USER,
  MAX_ATTEMPTS,
  checkCode,
  codeStatus,
  describeDeliveryError,
  findCodeSender,
  issueCode,
  noteCodeAccepted,
  recordCodeDelivery,
  sendCode,
  waitForCodeStatus,
  withdrawCode,
} = await import("./number-verification.js");

// Obviously fake numbers (555-01xx is reserved for fiction).
const claim = { orgId: "org-test", userId: "user-a", digits: "15555550123" };

async function issued(over: Partial<typeof claim> = {}): Promise<string> {
  const result = await issueCode({ ...claim, ...over });
  if (!result.ok) throw new Error("expected a code");
  return result.code;
}

beforeEach(() => {
  fake.data.clear();
  enqueueAndWait.mockReset();
  channels = [];
  accountsByChannel = {};
});

afterEach(() => {
  vi.useRealTimers();
});

describe("issueCode / checkCode", () => {
  it("accepts the code it sent, once", async () => {
    const code = await issued();
    expect(code).toMatch(/^\d{6}$/);
    expect(await checkCode(claim, code)).toEqual({ outcome: "ok" });
    // Single use: the same code again finds nothing.
    expect(await checkCode(claim, code)).toEqual({ outcome: "expired" });
  });

  it("is used once however requests with the right code overlap", async () => {
    // A check that finds the code gone counts its attempt on a fresh key. That
    // key must not be taken for the code by a check still on its way to use it,
    // so try the second and third request at every point of the first.
    const after = async (ticks: number, code: string) => {
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      return checkCode(claim, code);
    };
    for (let second = 0; second < 12; second++) {
      for (let third = 0; third < 12; third++) {
        fake.data.clear();
        const code = await issued();
        const outcomes = (await Promise.all([after(0, code), after(second, code), after(third, code)])).map((r) => r.outcome);
        expect(outcomes.filter((o) => o === "ok"), `second +${second}, third +${third}: ${outcomes.join(", ")}`).toHaveLength(1);
        expect([...fake.data.keys()].filter((key) => !key.includes(":rate:"))).toEqual([]);
      }
    }
  });

  it("stores only a hash of the code, never the code itself", async () => {
    const code = await issued();
    const stored = JSON.stringify([...fake.data.values()].map((entry) => [...(entry.value instanceof Map ? entry.value : [])]));
    expect(stored).not.toContain(code);
    expect([...fake.data.keys()].join(" ")).not.toContain(claim.digits);
  });

  it("expires after CODE_TTL_S", async () => {
    vi.useFakeTimers();
    const code = await issued();
    vi.advanceTimersByTime((CODE_TTL_S - 1) * 1000);
    const stillLive = await issued({ userId: "user-b" });
    vi.advanceTimersByTime(2 * 1000);
    expect(await checkCode(claim, code)).toEqual({ outcome: "expired" });
    // The other challenge, issued later, is still good — expiry is per code.
    expect(await checkCode({ ...claim, userId: "user-b" }, stillLive)).toEqual({ outcome: "ok" });
  });

  it("counts wrong codes down, then burns the challenge so even the right code fails", async () => {
    const code = await issued();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let left = MAX_ATTEMPTS - 1; left > 0; left--) {
      expect(await checkCode(claim, wrong)).toEqual({ outcome: "wrong", attemptsLeft: left });
    }
    expect(await checkCode(claim, wrong)).toEqual({ outcome: "locked" });
    expect(await checkCode(claim, code)).toEqual({ outcome: "expired" });
  });

  it("only the newest code works", async () => {
    const first = await issued();
    let second = await issued();
    while (second === first) second = await issued();
    expect((await checkCode(claim, first)).outcome).toBe("wrong");
    expect(await checkCode(claim, second)).toEqual({ outcome: "ok" });
  });

  it("is bound to the user who asked: the same code is worthless to anyone else", async () => {
    const code = await issued();
    expect(await checkCode({ ...claim, userId: "user-b" }, code)).toEqual({ outcome: "expired" });
    expect(await checkCode({ ...claim, orgId: "org-other" }, code)).toEqual({ outcome: "expired" });
    expect(await checkCode(claim, code)).toEqual({ outcome: "ok" });
  });

  it("leaves no stray key behind when checking a code nobody asked for", async () => {
    expect(await checkCode(claim, "123456")).toEqual({ outcome: "expired" });
    expect(fake.data.size).toBe(0);
  });

  it("withdrawCode drops a challenge whose code never went out", async () => {
    const code = await issued();
    await withdrawCode(claim);
    expect(await checkCode(claim, code)).toEqual({ outcome: "expired" });
  });
});

describe("rate limits", () => {
  it("caps codes per number, whoever asks", async () => {
    for (let i = 0; i < CODES_PER_NUMBER.max; i++) await issued({ userId: `user-${i}` });
    expect(await issueCode({ ...claim, userId: "user-late" })).toEqual({ ok: false, reason: "rate_limited", scope: "number" });
  });

  it("caps codes per user, whatever number they try", async () => {
    for (let i = 0; i < CODES_PER_USER.max; i++) await issued({ digits: `155555501${String(i).padStart(2, "0")}` });
    expect(await issueCode({ ...claim, digits: "15555550199" })).toEqual({ ok: false, reason: "rate_limited", scope: "user" });
  });

  it("a user out of budget does not also spend the number's", async () => {
    for (let i = 0; i < CODES_PER_USER.max; i++) await issued({ userId: "greedy", digits: `155555501${String(i).padStart(2, "0")}` });
    await issueCode({ ...claim, userId: "greedy" });
    // The real owner can still get a code for their number.
    expect((await issueCode(claim)).ok).toBe(true);
  });

  it("the window resets", async () => {
    vi.useFakeTimers();
    for (let i = 0; i < CODES_PER_NUMBER.max; i++) await issued({ userId: `user-${i}` });
    expect((await issueCode(claim)).ok).toBe(false);
    vi.advanceTimersByTime(CODES_PER_NUMBER.windowS * 1000 + 1);
    expect((await issueCode(claim)).ok).toBe(true);
  });
});

describe("findCodeSender / sendCode", () => {
  const running = { config: { desiredState: "running", connState: "connected" }, channelConfig: {} };
  const cloud: FakePlugin = {
    key: "whatsapp-cloud",
    accountScope: "org",
    senderIdFromPhone: (p) => p.replace(/\D/g, ""),
    sendAuthCode: async () => ({}),
  };
  // The deployment's one template (CONFIG defaults; no env override in tests).
  const template = { name: "xyne_verify_code", language: "en_US" };

  it("never sends from a personal number, whose owner could read the code", async () => {
    channels = [
      { key: "whatsapp", accountScope: "user", senderIdFromPhone: (p) => `${p.replace(/\D/g, "")}@s.whatsapp.net`, sendAuthCode: async () => ({}) },
    ];
    accountsByChannel = { whatsapp: [{ id: "personal", ...running }] };
    expect(await findCodeSender("org-test")).toEqual({ ok: false, reason: "no_business_number" });
  });

  it("sends the code from the running business number, through the one authentication template", async () => {
    channels = [cloud];
    accountsByChannel = {
      "whatsapp-cloud": [
        { id: "stopped", config: { desiredState: "stopped", connState: "disconnected" }, channelConfig: {} },
        // A notification template on the account changes nothing: codes never ride on it.
        { id: "biz", ...running, channelConfig: { notificationTemplate: { name: "fake_update", language: "en" } } },
      ],
    };
    const found = await findCodeSender("org-test");
    expect(found).toMatchObject({ ok: true, sender: { account: { id: "biz" }, template } });
    if (!found.ok) throw new Error("expected a sender");

    enqueueAndWait.mockResolvedValue({ ok: true, ref: { chatId: claim.digits, messageId: "wamid.FAKE1" } });
    expect(await sendCode(found.sender, claim.digits, "123456")).toEqual({ ok: true, messageId: "wamid.FAKE1" });
    expect(enqueueAndWait).toHaveBeenCalledWith("biz", { kind: "auth-code", chatId: claim.digits, template, code: "123456" });
  });

  it("reports a send the messenger refused, with its error code", async () => {
    channels = [cloud];
    accountsByChannel = { "whatsapp-cloud": [{ id: "biz", ...running }] };
    const found = await findCodeSender("org-test");
    if (!found.ok) throw new Error("expected a sender");
    enqueueAndWait.mockResolvedValue({ ok: false, error: "boom", code: 131030 });
    expect(await sendCode(found.sender, claim.digits, "123456")).toEqual({ ok: false, error: "boom", code: 131030 });
  });
});

describe("delivery receipts", () => {
  it("a code is 'sending', then 'accepted' once the messenger takes it", async () => {
    await issued();
    expect((await codeStatus(claim)).state).toBe("sending");
    await noteCodeAccepted(claim, "wamid.FAKE2");
    const status = await codeStatus(claim);
    expect(status.state).toBe("accepted");
    expect(status.expiresAt).toBeInstanceOf(Date);
  });

  it("a receipt moves the code forward and never back", async () => {
    await issued();
    await noteCodeAccepted(claim, "wamid.FAKE3");
    expect(await recordCodeDelivery({ messageId: "wamid.FAKE3", status: "delivered" })).toBe(true);
    // Out of order: a late "sent" must not undo "delivered".
    await recordCodeDelivery({ messageId: "wamid.FAKE3", status: "sent" });
    expect((await codeStatus(claim)).state).toBe("delivered");
    await recordCodeDelivery({ messageId: "wamid.FAKE3", status: "read" });
    expect((await codeStatus(claim)).state).toBe("read");
  });

  it("a failed receipt carries a reason a person can act on", async () => {
    await issued();
    await noteCodeAccepted(claim, "wamid.FAKE4");
    await recordCodeDelivery({ messageId: "wamid.FAKE4", status: "failed", errorCode: 131026, errorTitle: "Message undeliverable" });
    const status = await codeStatus(claim);
    expect(status.state).toBe("failed");
    expect(status.error).toContain("couldn't deliver");
    expect(status.error).toContain("131026");
  });

  it("ignores receipts for messages that are not codes", async () => {
    expect(await recordCodeDelivery({ messageId: "wamid.SOMETHING_ELSE", status: "failed", errorCode: 131026 })).toBe(false);
  });

  it("a receipt for a used or replaced code changes nothing", async () => {
    const code = await issued();
    await noteCodeAccepted(claim, "wamid.FAKE5");
    expect(await checkCode(claim, code)).toEqual({ outcome: "ok" });
    expect(await recordCodeDelivery({ messageId: "wamid.FAKE5", status: "delivered" })).toBe(true);
    expect((await codeStatus(claim)).state).toBe("none");
  });

  it("waitForCodeStatus answers at once when the state already moved, and waits on the receipt otherwise", async () => {
    await issued();
    await noteCodeAccepted(claim, "wamid.FAKE6");
    waitForPush.mockClear();
    expect((await waitForCodeStatus(claim, "sending", 25)).state).toBe("accepted");
    expect(waitForPush).not.toHaveBeenCalled();
    waitForPush.mockImplementationOnce(async () => {
      await recordCodeDelivery({ messageId: "wamid.FAKE6", status: "delivered" });
      return "1";
    });
    expect((await waitForCodeStatus(claim, "accepted", 25)).state).toBe("delivered");
    expect(waitForPush).toHaveBeenCalledTimes(1);
  });

  it("a stale wake-up (left by an earlier change) does not end the wait early", async () => {
    await issued();
    await noteCodeAccepted(claim, "wamid.FAKE7");
    waitForPush.mockReset();
    // First pop: the leftover signal from noteCodeAccepted — nothing changed.
    waitForPush.mockImplementationOnce(async () => "1");
    // Second pop: the real receipt.
    waitForPush.mockImplementationOnce(async () => {
      await recordCodeDelivery({ messageId: "wamid.FAKE7", status: "delivered" });
      return "1";
    });
    expect((await waitForCodeStatus(claim, "accepted", 25)).state).toBe("delivered");
    expect(waitForPush).toHaveBeenCalledTimes(2);
  });

  it("gives up with the current state when nothing arrives in time", async () => {
    await issued();
    await noteCodeAccepted(claim, "wamid.FAKE8");
    waitForPush.mockReset();
    waitForPush.mockImplementation(async () => null);
    expect((await waitForCodeStatus(claim, "accepted", 25)).state).toBe("accepted");
    expect(waitForPush).toHaveBeenCalledTimes(1);
  });

  it("explains Meta's common refusals in plain words, keeping the code", () => {
    expect(describeDeliveryError(131030)).toMatch(/recipient list.*\(code 131030\)/);
    // A missing template names the one Claw sends through, so the admin knows what to create.
    expect(describeDeliveryError(132001)).toMatch(/named "xyne_verify_code" \(en_US\).*Authentication, Copy code/);
    expect(describeDeliveryError(999999, "Some new error")).toBe("WhatsApp said: Some new error (code 999999)");
    expect(describeDeliveryError(undefined)).toBe("WhatsApp didn't deliver the code.");
  });
});
