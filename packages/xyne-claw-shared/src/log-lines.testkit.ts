import { Writable } from "node:stream";
import winston from "winston";
import { logger } from "./logger.js";

/** For tests: the lines the loggers write from now until stop(), as the real formatter finishes them. */
export function recordLog(level = logger.level) {
  const lines: string[] = [];
  const before = logger.level;
  const transport = new winston.transports.Stream({
    stream: new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    }),
  });
  logger.level = level;
  logger.add(transport);
  return {
    lines,
    /** The last line's text, between its component and its fields. */
    text: (): string | undefined => /: \[[^\]]*\] (.*?)(?: \{.*)?\n$/s.exec(lines.at(-1) ?? "")?.[1],
    /** The last line's fields. */
    fields: (): Record<string, unknown> => JSON.parse(/ (\{.*\})\n$/s.exec(lines.at(-1) ?? "")?.[1] ?? "{}"),
    stop(): void {
      logger.remove(transport);
      logger.level = before;
    },
  };
}
