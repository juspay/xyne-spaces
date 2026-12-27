import type { Request } from "express";

export function requestPath(req: Request): string {
  return (req.originalUrl || req.url || "").split("?")[0] ?? "";
}
