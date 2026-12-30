type Fields = Record<string, unknown>;

/** One JSON line; `fields` first, so that none can take the place of the line's own. */
function write(level: "info" | "error", event: string, fields: Fields = {}): void {
  const line = JSON.stringify({ ...fields, time: new Date().toISOString(), level, event });
  if (level === "info") console.log(line);
  else console.error(line);
}

export const log = {
  info: (event: string, fields?: Fields) => write("info", event, fields),
  error: (event: string, fields?: Fields) => write("error", event, fields),
};
