import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import { expect, it, vi } from "vitest";
import { logger } from "../logger.js";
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
