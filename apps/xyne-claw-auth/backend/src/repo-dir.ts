import { fileURLToPath } from "node:url";

/** The repo's folder, or the image's with the same layout: src/ and dist/ lie at the same depth. */
export const REPO_DIR = fileURLToPath(new URL("../../../../", import.meta.url));
