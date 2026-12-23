import type { Page } from "playwright";
import { LevelMeter } from "./audioDiagnostics.js";
import { LivekitPublisher, decodePcm } from "./livekitPublisher.js";
import { startCapture, type EndReason, type Speaker } from "./meetPage.js";
import type { MeetingMedia } from "./meetingMedia.js";
import type { LivekitCredentials, SessionBackend } from "./session.js";
import { SpeakerRouter } from "./speakerRouter.js";

/** Captures the meeting's audio in the page and publishes it, one LiveKit participant per speaker. */
export class LivekitMedia implements MeetingMedia {
  private publisher: LivekitPublisher | null = null;
  private router: SpeakerRouter | null = null;
  /** Audio handed over by the page since the last `stats`. */
  private audio = { chunks: 0, samples: 0, withSpeaker: 0, level: new LevelMeter() };

  constructor(
    private readonly sessionId: string,
    private readonly backend: Pick<SessionBackend, "livekitCredentials">,
    private readonly livekitUrlOverride: string | undefined,
  ) {}

  async prepare(): Promise<string[]> {
    return [];
  }

  async install(): Promise<void> {}

  /**
   * The backend makes the LiveKit room only now, so a bot stuck in the lobby never leaves a
   * "live" recording behind.
   */
  async start(page: Page): Promise<void> {
    const publisher = new LivekitPublisher(this.sessionId, "default");
    this.publisher = publisher;
    await publisher.connect(() => this.credentials());
    const router = new SpeakerRouter(this.sessionId, publisher, (speaker) => {
      const sink = new LivekitPublisher(this.sessionId, "speaker");
      // A speaker whose connection fails falls back to the default participant.
      void sink.connect(() => this.credentials(speaker)).catch(() => undefined);
      return sink;
    });
    this.router = router;
    await startCapture(page, (base64Pcm, speaker) => {
      const samples = decodePcm(base64Pcm);
      this.audio.chunks += 1;
      this.audio.samples += samples.length;
      this.audio.level.add(samples);
      if (speaker) this.audio.withSpeaker += 1;
      router.push(samples, speaker);
    });
  }

  get lost(): EndReason | null {
    return this.publisher?.disconnected ? "livekit_disconnected" : null;
  }

  /** No chunks, or null levels, while people talk means nothing reaches the transcript. */
  stats(): Record<string, unknown> {
    const { chunks, samples, withSpeaker, level } = this.audio;
    this.audio = { chunks: 0, samples: 0, withSpeaker: 0, level: new LevelMeter() };
    return { chunks, audioSeconds: Math.round(samples / 48_000), chunksWithSpeaker: withSpeaker, ...level.read() };
  }

  async close(): Promise<void> {
    await this.router?.close().catch(() => undefined);
    await this.publisher?.close().catch(() => undefined);
  }

  private async credentials(speaker?: Speaker): Promise<LivekitCredentials> {
    const credentials = await this.backend.livekitCredentials(speaker);
    return this.livekitUrlOverride ? { ...credentials, livekitUrl: this.livekitUrlOverride } : credentials;
  }
}
