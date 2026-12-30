import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  decideRunControl,
  handleRunControlMessage,
  readRunControl,
  signRunControl,
  type RunControlMessage,
  type RunControlRequest,
} from "../src/run-control.js";
import { podName } from "../src/run-ownership.js";
import { signPodRecord } from "../src/service-assertion.js";
import { useRuntimeTestKey } from "./runtime-test-key.js";

const cancel: RunControlRequest = { type: "cancel", sessionId: "sess-1", userId: "user-1" };

beforeEach(() => {
  useRuntimeTestKey();
});

describe("readRunControl", () => {
  it("reads what a pod signed", () => {
    expect(readRunControl(signRunControl(cancel))).toEqual({ ...cancel, origin: podName() });
    const interrupt: RunControlRequest = { type: "interrupt", sessionId: "sess-1", requestedBy: "user-2" };
    expect(readRunControl(signRunControl(interrupt))).toEqual({ ...interrupt, origin: podName() });
  });

  it("refuses an unsigned, changed or expired message, and one signed as something else", () => {
    const signed = signRunControl(cancel);
    const [head, body, sig] = signed.split(".");
    const other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), sessionId: "sess-2" })).toString("base64url");
    const claims = { ...cancel, origin: "pod-a" };
    const refused = {
      plain: JSON.stringify({ ...claims, issuedAt: Date.now() }),
      changed: `${head}.${other}.${sig}`,
      expired: signPodRecord("xyne-run-control+jwt", claims, -60),
      "another type": signPodRecord("xyne-run-owner+jwt", claims, 60),
      text: "{not json",
    };
    for (const [name, raw] of Object.entries(refused)) expect(readRunControl(raw), name).toBeNull();
    delete process.env["CLAW_RUNTIME_PRIVATE_KEY"];
    useRuntimeTestKey();
    expect(readRunControl(signed), "another key").toBeNull();
  });

  it("refuses unknown types and missing fields", () => {
    for (const change of [{ type: "boom" }, { sessionId: "" }, { origin: "" }]) {
      expect(readRunControl(signPodRecord("xyne-run-control+jwt", { ...cancel, origin: "pod-a", ...change }, 60))).toBeNull();
    }
  });
});

describe("handleRunControlMessage", () => {
  const applierFor = (...local: string[]) => vi.fn((m: RunControlMessage) => local.includes(m.sessionId));

  it("applies when the session is local", () => {
    const apply = applierFor("sess-1");
    expect(handleRunControlMessage(signRunControl(cancel), { apply })).toBe("applied");
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("ignores a session this pod does not hold", () => {
    expect(handleRunControlMessage(signRunControl(cancel), { apply: applierFor() })).toBe("not_local");
  });

  it("never applies a message no pod signed", () => {
    const apply = applierFor("sess-1");
    expect(handleRunControlMessage(JSON.stringify({ ...cancel, origin: "pod-a", issuedAt: Date.now() }), { apply })).toBe("invalid");
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("decideRunControl", () => {
  it("forwards when another pod owns the session", async () => {
    const published: RunControlRequest[] = [];
    const decision = await decideRunControl(
      { type: "cancel", sessionId: "sess-1", userId: "user-1" },
      {
        currentOwnerPod: async () => "pod-b",
        publish: async (req) => {
          published.push(req);
          return true;
        },
      },
    );
    expect(decision).toEqual({ action: "forwarded", ownerPod: "pod-b" });
    expect(published).toHaveLength(1);
    expect(published[0]?.userId).toBe("user-1");
  });

  it("answers not_running when no pod owns the session", async () => {
    const publish = vi.fn(async () => true);
    const decision = await decideRunControl(
      { type: "cancel", sessionId: "sess-1" },
      { currentOwnerPod: async () => null, publish },
    );
    expect(decision).toEqual({ action: "not_running" });
    expect(publish).not.toHaveBeenCalled();
  });

  it("falls back to not_running when publish or lookup fails", async () => {
    const failedPublish = await decideRunControl(
      { type: "interrupt", sessionId: "sess-1", requestedBy: "user-1" },
      { currentOwnerPod: async () => "pod-b", publish: async () => false },
    );
    expect(failedPublish).toEqual({ action: "not_running" });

    const failedLookup = await decideRunControl(
      { type: "cancel", sessionId: "sess-1" },
      {
        currentOwnerPod: async () => {
          throw new Error("redis down");
        },
        publish: async () => true,
      },
    );
    expect(failedLookup).toEqual({ action: "not_running" });
  });
});

describe("the cancel and interrupt routes", () => {
  const claw = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

  it("take the person from claw-auth's signature, not from x-user-id", async () => {
    vi.stubEnv("REDIS_HOST", "");
    vi.stubEnv("CLAW_SERVICE_PUBLIC_KEYS", JSON.stringify({ "claw-1": claw.publicKey.export({ type: "spki", format: "pem" }) }));
    const { ensureActiveRun, runRouter } = await import("../src/routes/run.js");
    const server = express().use(runRouter).listen(0, "127.0.0.1");
    await new Promise((ready) => server.once("listening", ready));
    const post = async (path: string, act?: string) => {
      const now = Math.floor(Date.now() / 1000);
      const input = `${part({ alg: "ES256", typ: "xyne-service+jwt", kid: "claw-1" })}.${part({ iss: "xyne-claw-auth", aud: "xyne-claw", iat: now, exp: now + 60, jti: randomUUID(), htm: "POST", htu: path, act })}`;
      const token = `${input}.${sign("sha256", Buffer.from(input), { key: claw.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", headers: { "x-service-assertion": token, "x-user-id": "owner" } });
      return res.status;
    };
    try {
      const run = ensureActiveRun("sess-1", { userId: "owner" });
      expect(await post("/run/sess-1/interrupt-with-reply")).toBe(403);
      expect(await post("/run/sess-1/cancel")).toBe(403);
      expect(await post("/run/sess-1/cancel", "teammate")).toBe(403);
      expect([run.gracefulInterruptRequested ?? false, run.abortController.signal.aborted]).toEqual([false, false]);
      expect(await post("/run/sess-1/interrupt-with-reply", "teammate")).toBe(200);
      expect(run.gracefulInterruptRequested).toBe(true);
      expect(await post("/run/sess-1/cancel", "owner")).toBe(200);
      expect(run.abortController.signal.aborted).toBe(true);
    } finally {
      server.close();
      vi.unstubAllEnvs();
    }
  }, 30_000);
});
