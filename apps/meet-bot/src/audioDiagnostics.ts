import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Page } from "playwright";

const run = promisify(execFile);

/** How loud captured audio was: numbers only, never the audio itself. */
export class LevelMeter {
  private peak = 0;
  private squares = 0;
  private samples = 0;

  add(pcm: Int16Array): void {
    for (const sample of pcm) {
      const size = Math.abs(sample);
      if (size > this.peak) this.peak = size;
      this.squares += sample * sample;
    }
    this.samples += pcm.length;
  }

  /** Levels in dBFS (0 is the loudest possible; speech is around -40 to -15), null for pure silence. */
  read(): { peakDbfs: number | null; rmsDbfs: number | null } {
    return { peakDbfs: dbfs(this.peak), rmsDbfs: dbfs(Math.sqrt(this.squares / Math.max(1, this.samples))) };
  }
}

function dbfs(level: number): number | null {
  return level > 0 ? Math.round(20 * Math.log10(level / 0x8000)) : null;
}

/** What Chrome itself reports about the meeting's audio: `audioDiagnostics()` in inpage/meet-capture.js. */
export async function readPageAudio(page: Page): Promise<Record<string, unknown>> {
  try {
    return (await page.evaluate("window.__xyneMeetBot.audioDiagnostics()")) as Record<string, unknown>;
  } catch (error) {
    return { pageError: errorLine(error) };
  }
}

/**
 * The virtual sound card Chrome plays into (docker-entrypoint.sh). `RUNNING` with at least
 * one stream means Chrome is playing; WebRTC decodes nothing without it.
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
    return { deviceError: errorLine(error) };
  }
}

async function pactl(kind: string): Promise<string[]> {
  const { stdout } = await run("pactl", ["list", "short", kind], { timeout: 3_000 });
  return stdout.split("\n").filter(Boolean);
}

function errorLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200);
}
