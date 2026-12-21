import { describe, expect, it } from "vitest";
import { LevelMeter } from "../src/audioDiagnostics.js";

describe("LevelMeter", () => {
  it("reads null for silence and for no audio at all", () => {
    const meter = new LevelMeter();
    expect(meter.read()).toEqual({ peakDbfs: null, rmsDbfs: null });
    meter.add(new Int16Array(4096));
    expect(meter.read()).toEqual({ peakDbfs: null, rmsDbfs: null });
  });

  it("reads full scale as 0 dBFS, the most negative sample included", () => {
    const meter = new LevelMeter();
    meter.add(new Int16Array([-32768, -32768]));
    expect(meter.read()).toEqual({ peakDbfs: 0, rmsDbfs: 0 });
  });

  it("keeps the peak while silence lowers the average", () => {
    const meter = new LevelMeter();
    meter.add(new Int16Array(100).fill(3277));
    meter.add(new Int16Array(900));
    expect(meter.read()).toEqual({ peakDbfs: -20, rmsDbfs: -30 });
  });
});
