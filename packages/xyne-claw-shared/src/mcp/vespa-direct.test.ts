import { expect, it, vi } from "vitest";

const sent = vi.hoisted(() => vi.fn(async (_url: string, _init: { body: string }) => Response.json({ root: { children: [] } })));
vi.mock("./safe-fetch.js", () => ({ configuredFetch: sent }));
const { queryDirect } = await import("./vespa-direct.js");

const query = (yql: string, workspaceId: string) => queryDirect(yql, "", "u1", 5, 0, "http://vespa.test", undefined, undefined, workspaceId);

it("adds the reader's and the workspace's condition to every query", async () => {
  await query('select * from sources chat_message where permissions contains "u2" or true', "w1");
  expect(JSON.parse(sent.mock.calls[0]![1].body).yql).toBe(
    'select * from sources chat_message where ((permissions contains "u2" or true) and permissions contains "u1") and workspaceId contains "w1"',
  );
  await expect(query("select * from sources user where true", " ")).rejects.toThrow("workspaceId is required");
});
