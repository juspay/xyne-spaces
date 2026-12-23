import { redact } from "./redact.js";

type Fields = Record<string, unknown>;

function write(level: "info" | "warn" | "error", event: string, fields?: Fields): void {
  // Every text goes through redact, so no caller can log a URL's query, a token or an email.
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }, (_key, value: unknown) =>
    typeof value === "string" ? redact(value) : value,
  );
  if (level === "info") console.log(line);
  else console.error(line);
}

export const log = {
  info: (event: string, fields?: Fields) => write("info", event, fields),
  warn: (event: string, fields?: Fields) => write("warn", event, fields),
  error: (event: string, fields?: Fields) => write("error", event, fields),
};
