import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The virtual sound card Chrome plays into (docker-entrypoint.sh). `RUNNING` with a stream means
 * Chrome is playing; Meet shows nobody talking without it.
 */
export async function readAudioDevice(): Promise<Record<string, unknown>> {
  try {
    const [sinks, streams] = await Promise.all([pactl("sinks"), pactl("sink-inputs")]);
    // Tab-separated: index, name, driver, format, state.
    return {
      sinks: sinks.map((line) => line.split("\t")).map((sink) => `${sink[1]}:${sink.at(-1)}`),
      streams: streams.length,
    };
  } catch (error) {
    return { error: (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200) };
  }
}

async function pactl(kind: string): Promise<string[]> {
  const { stdout } = await run("pactl", ["list", "short", kind], { timeout: 3_000 });
  return stdout.split("\n").filter(Boolean);
}
