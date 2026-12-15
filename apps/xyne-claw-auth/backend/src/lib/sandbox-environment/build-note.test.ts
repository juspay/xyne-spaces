import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { verifyGitBuildNote } from "xyne-claw-shared";
import { BUILD_NOTE_ANNOTATION, PREVIEW_BUILD_NOTE_KID, buildNoteOf, previewBuildNoteKey, signEnvironmentBuildNote } from "./build-note.js";
import { TEST_NOTE_KEY, TEST_NOTE_NOW, TEST_NOTE_PUBLIC_KEYS } from "./test-fixtures.js";

const NOTE = {
  environment: "acme-web",
  job: "acme-web-golden-builder",
  namespace: "sandboxes",
  repos: ["git.example.net/acme/web", "github.com/acme-org/shared-lib"],
  now: TEST_NOTE_NOW,
  days: 90,
};
const EXPECTED = { job: "acme-web-golden-builder", namespace: "sandboxes" };
const job = (annotations: Record<string, unknown>) => stringify({ apiVersion: "batch/v1", kind: "Job", metadata: { name: EXPECTED.job, annotations } });

describe("the build note claw-auth signs", () => {
  it("is accepted by a gateway holding the public key, for that Job only, for the given days only", () => {
    const token = signEnvironmentBuildNote({ ...NOTE, key: TEST_NOTE_KEY });
    expect(verifyGitBuildNote(token, { keys: TEST_NOTE_PUBLIC_KEYS, expected: EXPECTED, now: TEST_NOTE_NOW + 1 })).toMatchObject({
      ok: true,
      note: { v: 1, job: EXPECTED.job, ns: "sandboxes", env: "acme-web", iat: TEST_NOTE_NOW, exp: TEST_NOTE_NOW + 90 * 86_400, repos: NOTE.repos },
    });
    expect(verifyGitBuildNote(token, { keys: TEST_NOTE_PUBLIC_KEYS, expected: { ...EXPECTED, job: "other-golden-builder" }, now: TEST_NOTE_NOW + 1 })).toEqual({ ok: false, reason: "not-for-this-job" });
    expect(verifyGitBuildNote(token, { keys: TEST_NOTE_PUBLIC_KEYS, expected: EXPECTED, now: TEST_NOTE_NOW + 90 * 86_400 + 1 })).toEqual({ ok: false, reason: "expired" });
  });

  it("is never signed past the format's limit or for no repository", () => {
    expect(() => signEnvironmentBuildNote({ ...NOTE, days: 367, key: TEST_NOTE_KEY })).toThrow();
    expect(() => signEnvironmentBuildNote({ ...NOTE, repos: [], key: TEST_NOTE_KEY })).toThrow();
    expect(() => signEnvironmentBuildNote({ ...NOTE, repos: ["https://github.com/acme-org/shared-lib.git"], key: TEST_NOTE_KEY })).toThrow();
  });
});

describe("a preview's note", () => {
  it("is signed with one in-memory key that no gateway holds", () => {
    const key = previewBuildNoteKey();
    expect(previewBuildNoteKey()).toBe(key);
    expect(key.kid).toBe(PREVIEW_BUILD_NOTE_KID);
    const token = signEnvironmentBuildNote({ ...NOTE, key });
    expect(verifyGitBuildNote(token, { keys: TEST_NOTE_PUBLIC_KEYS, expected: EXPECTED, now: TEST_NOTE_NOW + 1 })).toEqual({ ok: false, reason: "unknown-key" });
    // even a gateway given some key under the same id refuses it: only the in-memory private key could sign it
    const other = createPublicKey(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey).export({ type: "spki", format: "pem" }).toString();
    expect(verifyGitBuildNote(token, { keys: { [PREVIEW_BUILD_NOTE_KID]: other }, expected: EXPECTED, now: TEST_NOTE_NOW + 1 })).toEqual({ ok: false, reason: "bad-signature" });
  });
});

describe("reading the note out of a builder file", () => {
  it("gives the token, its key id and what it says", () => {
    const token = signEnvironmentBuildNote({ ...NOTE, key: TEST_NOTE_KEY });
    expect(buildNoteOf(job({ [BUILD_NOTE_ANNOTATION]: token }))).toEqual({
      ok: true,
      token,
      kid: TEST_NOTE_KEY.kid,
      payload: { v: 1, job: EXPECTED.job, ns: "sandboxes", env: "acme-web", iat: TEST_NOTE_NOW, exp: TEST_NOTE_NOW + 90 * 86_400, repos: NOTE.repos },
    });
  });

  it("says why it cannot, and never throws", () => {
    expect(buildNoteOf("kind: [unclosed\n")).toMatchObject({ ok: false });
    expect(buildNoteOf("")).toMatchObject({ ok: false });
    expect(buildNoteOf(job({}))).toEqual({ ok: false, problem: "the builder Job carries no build note" });
    expect(buildNoteOf(job({ [BUILD_NOTE_ANNOTATION]: 42 }))).toEqual({ ok: false, problem: "the builder Job carries no build note" });
    expect(buildNoteOf(job({ [BUILD_NOTE_ANNOTATION]: "a.b.c" }))).toMatchObject({ ok: false });
  });
});
