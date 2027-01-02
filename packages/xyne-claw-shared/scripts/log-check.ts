/** An entry of every build, which bundle.mjs runs once and removes: one line with a name and an id. */
import { createLogger } from "../src/logger.js";

const log = createLogger("log-check");
const [fileName, runId] = process.argv.slice(2);
log.info(`read ${fileName} for ${runId}`);
