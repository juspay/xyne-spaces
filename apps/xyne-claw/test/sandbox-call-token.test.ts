import { createHash, createPrivateKey, createPublicKey, verify } from "node:crypto";
import { expect, it } from "vitest";
import { signSandboxCall, verifyServiceAssertion } from "../src/service-assertion.js";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();

const part = (p: string) => JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as Record<string, unknown>;

it("signs one call to one port of one sandbox, for as long as asked", () => {
  const token = signSandboxCall({ sandboxId: "box-1", namespace: "ns-1", port: 8888, method: "POST", path: "/execute", query: "", body: "{}" }, 60)["X-Sandbox-Token"]!;
  const [header, payload, signature] = token.split(".") as [string, string, string];
  expect(part(header)).toEqual({ alg: "ES256", typ: "xyne-sandbox+jwt", kid: "runtime-1" });
  const claims = part(payload);
  expect(claims).toMatchObject({ iss: "xyne-claw", aud: "xyne-sandbox-router", sbx: "box-1", ns: "ns-1", port: 8888, htm: "POST", htu: "/execute" });
  expect(Number(claims["exp"]) - Number(claims["iat"])).toBe(60);
  const key = createPublicKey(createPrivateKey(process.env["CLAW_RUNTIME_PRIVATE_KEY"]!));
  expect(verify("sha256", Buffer.from(`${header}.${payload}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))).toBe(true);
});

it("names each call, its query and its body", () => {
  const claims = (query: string, body: string) => part(signSandboxCall({ sandboxId: "box-1", namespace: "ns-1", port: 8888, method: "POST", path: "/x", query, body }, 60)["X-Sandbox-Token"]!.split(".")[1]!);
  const [one, two] = [claims("", "é"), claims("a=1", "")];
  expect(one["jti"]).not.toBe(two["jti"]);
  expect([one["bh"], "htq" in one, two["htq"]]).toEqual([createHash("sha256").update("é").digest("base64url"), false, "a=1"]);
});

it("is no service assertion", () => {
  const token = signSandboxCall({ sandboxId: "box-1", namespace: "ns-1", port: 8888, method: "POST", path: "/execute", query: "", body: "{}" }, 60)["X-Sandbox-Token"];
  expect(verifyServiceAssertion(token, { allow: ["xyne-claw"], method: "GET", path: "/" })).toBe("wrong-type");
});
