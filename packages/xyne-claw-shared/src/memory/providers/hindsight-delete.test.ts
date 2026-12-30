import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { bankIdForAgentOrg, DIGITAL_TWIN_BANK_ID } from "../types.js";
import { HindsightProvider } from "./hindsight.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("marks Hindsight's observation curation rejection with a stable error code", async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: false,
    status: 400,
    text: async () =>
      JSON.stringify({
        detail:
          "Memory 'obs-1' is a observation; only world/experience facts can be curated. Observations are derived and regenerate from their sources.",
      }),
  });
  vi.stubGlobal("fetch", fetchMock);
  const provider = new HindsightProvider({ url: "http://hindsight.test" });

  await expect(provider.deleteMemory(DIGITAL_TWIN_BANK_ID, randomUUID())).rejects.toThrow(
    "HINDSIGHT_DERIVED_OBSERVATION",
  );
});

test("delete-by-tag retires raw facts and skips direct observation invalidation", async () => {
  const world = randomUUID();
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        items: [
          { id: "obs-1", fact_type: "observation", tags: ["user:u1"] },
          { id: world, fact_type: "world", tags: ["user:u1"] },
          { id: "other-user", fact_type: "experience", tags: ["user:u2"] },
        ],
      }),
    })
    .mockResolvedValueOnce({ ok: true, status: 200 });
  vi.stubGlobal("fetch", fetchMock);
  const provider = new HindsightProvider({ url: "http://hindsight.test" });

  await expect(provider.deleteByTag(DIGITAL_TWIN_BANK_ID, "user:u1")).resolves.toBe(1);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1]?.[0]).toContain(`/memories/${world}`);
  expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "PATCH" });
});

test("a bank id and a memory id are refused in any other form, before a call", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  const provider = new HindsightProvider({ url: "http://hindsight.test" });
  const bank = bankIdForAgentOrg("My Agent", "org-1");
  const memory = randomUUID();

  await provider.deleteMemory(bank, memory);
  expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://hindsight.test/v1/default/banks/${bank}/memories/${memory}`);
  for (const id of ["", ".", "..", "../x", "a/b", "a?b", "a%2Fb", `${memory}0`, `xyne-${"a".repeat(58)}`, `${bank}\n`]) {
    await expect(provider.deleteMemory(bank, id), id).rejects.toThrow("invalid memory id");
    await expect(provider.getMemory(bank, id), id).rejects.toThrow("invalid memory id");
    await expect(provider.getMemoryHistory(bank, id), id).rejects.toThrow("invalid memory id");
    await expect(provider.getMemory(id, memory), id).rejects.toThrow("invalid bank id");
  }
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
