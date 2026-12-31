/** Chrome for one Google Meet, lent to the Meet bot (apps/meet-bot). No secrets here. See README.md. */
import { readAudioDevice } from "./audioDevice.js";
import { launchChrome } from "./chrome.js";
import { loadConfig } from "./config.js";
import { log } from "./log.js";
import { createRunner } from "./server.js";

const AUDIO_DEVICE_EVERY_MS = 60_000;

const config = loadConfig();
const server = createRunner(
  config,
  async (relay) => {
    const browser = await launchChrome(config, relay);
    if (process.platform === "linux") {
      setInterval(async () => log.info("audio_device", await readAudioDevice()), AUDIO_DEVICE_EVERY_MS).unref();
    }
    return browser;
  },
  // The container starts afresh, with nothing of this meeting left.
  () => process.exit(0),
);
server.listen(config.port, config.host, () => log.info("runner_ready", { port: config.port, sandbox: config.chromeSandbox }));

for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));
