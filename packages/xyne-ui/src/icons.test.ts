import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

describe("icons", () => {
  it("no file under src/ imports lucide-react (use @xyne/icons; see the README 'icon swap')", () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => !file.endsWith("icons.test.ts"))
      .filter((file) =>
        /from\s+["']lucide-react["']|require\(["']lucide-react["']\)/.test(
          readFileSync(file, "utf8"),
        ),
      )
      .map((file) => file.slice(SRC.length + 1));
    expect(offenders).toEqual([]);
  });
});
