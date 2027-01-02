import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import { expect, it, vi } from "vitest";
import { logger, loggerContext } from "../logger.js";
import { requestLogger } from "./requestLogger.js";

it.each([["/chat", "info"], ["/webhook/progress", "debug"]] as const)("logs only %s at start and finish", (path, level) => {
  const log = vi.spyOn(logger, level).mockReturnValue(logger);
  const req = { headers: {}, originalUrl: `${path}?q=${crypto.randomUUID()}`, url: "/local" } as Request;
  const res = new EventEmitter() as Response;
  requestLogger(req, res, () => res.emit("finish"));
  expect(log).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenCalledWith("Request start", expect.objectContaining({ url: path }));
  expect(log).toHaveBeenCalledWith("Request end", expect.objectContaining({ url: path }));
  log.mockRestore();
});

it("takes an id from a header only when it has the shape of one", () => {
  const context = (headers: Record<string, string>) => {
    let got: unknown;
    requestLogger({ headers, originalUrl: "/chat", url: "/chat" } as unknown as Request, new EventEmitter() as Response, () => (got = loggerContext.getStore()));
    return got;
  };
  expect(context({ "x-request-id": "r-1", "x-trace-id": "t.2", "x-session-id": "s_3" })).toEqual({ requestId: "r-1", traceId: "t.2", sessionId: "s_3" });
  expect(context({ "x-request-id": "two words", "x-trace-id": "two words", "x-session-id": "a@example.com" })).toEqual({ requestId: expect.stringMatching(/^[\da-f]{8}$/) });
});
