import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../queue/scheduled-jobs-queue.js", () => ({}));

const { timeInWords } = await import("./scheduled-job-time.js");

describe("a job's time in words", () => {
  it.each([
    ["0 10 * * *", "At 10:00 AM, IST (`0 10 * * *`)"],
    ["0 9 1 * *", "At 09:00 AM, on day 1 of the month, IST (`0 9 1 * *`)"],
    // cronstrue would say something else than the scheduler does.
    ["0 9 * * 1/2", "`0 9 * * 1/2` (IST)"],
    ["0 9 * * MON/2", "`0 9 * * MON/2` (IST)"],
    ["0 9 1-7 * 1", "`0 9 1-7 * 1` (IST)"],
    ["0 9 1 * 1", "`0 9 1 * 1` (IST)"],
    ["@daily", "`@daily` (IST)"],
  ])("%s", (cron, words) => expect(timeInWords("cron", cron)).toBe(words));

  it("of a one-time job is in IST", () => {
    expect(timeInWords("once", "2027-01-05T04:30:00.000Z")).toMatch(/5 Jan 2027.*10:00.*IST/);
  });
});
