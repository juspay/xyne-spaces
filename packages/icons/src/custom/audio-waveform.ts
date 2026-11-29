// Hand-drawn to the Pikaicons grid (24px, 2px round strokes); no Figma source yet.
import { createPikaIcon } from "../createPikaIcon.js";
import type { IconVariants } from "../types.js";

const OUTER = "M3 10V14M21 10.5V13.5";
const INNER = "M7.5 6V18M12 3V21M16.5 7.5V16.5";

const audioWaveform: IconVariants = {
  "Stroke": [["path", { d: `${OUTER}${INNER}`, stroke: "currentColor", key: "s0" }]],
  "Solid": [["path", { d: `${OUTER}${INNER}`, stroke: "currentColor", key: "s0" }]],
  "Contrast": [
    ["path", { d: OUTER, stroke: "currentColor", opacity: 0.28, key: "c0" }],
    ["path", { d: INNER, stroke: "currentColor", key: "c1" }],
  ],
  "Duo Stroke": [
    ["path", { d: OUTER, stroke: "currentColor", opacity: 0.28, key: "d0" }],
    ["path", { d: INNER, stroke: "currentColor", key: "d1" }],
  ],
  "Duo Solid": [
    ["path", { d: OUTER, stroke: "currentColor", opacity: 0.28, key: "d0" }],
    ["path", { d: INNER, stroke: "currentColor", key: "d1" }],
  ],
};

export const AudioWaveform = createPikaIcon("audio-waveform", audioWaveform);
export default AudioWaveform;
