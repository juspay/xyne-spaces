import { fileURLToPath } from "node:url";

/** This package's folder, which holds the skill folders: src/ and dist/ both lie in it. */
export const PACKAGE_DIR = fileURLToPath(new URL("../", import.meta.url));
