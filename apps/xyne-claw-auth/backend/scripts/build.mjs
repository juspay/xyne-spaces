/** Production build into dist/: the service, the seed and, where the private build adds it, the extension. */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleService } from "../../../../packages/xyne-claw-shared/scripts/bundle.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extension = "src/extensions/index.ts";
const pdfkit = path.dirname(createRequire(import.meta.url).resolve("pdfkit"));

await bundleService({
  root,
  entries: {
    main: "src/main.ts",
    seed: "prisma/seed.ts",
    ...(existsSync(path.join(root, extension)) ? { extension } : {}),
  },
  splitting: true,
  // The generated client and its engine; the migration job runs the Prisma CLI from the same image.
  external: ["@prisma/client"],
  files: {
    data: path.join(pdfkit, "data"), // pdfkit's fonts
    "evals/ui-tester": path.join(root, "../../../packages/xyne-claw-shared/evals/ui-tester"), // a subagent template's samples
  },
});
