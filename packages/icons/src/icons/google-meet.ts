// Hand-drawn (Pikaicons has no Google Meet icon). build-icons.mjs regenerates index.ts and
// meta.ts, so re-add the google-meet lines there after a rebuild.
import { createPikaIcon } from "../createPikaIcon.js";
import type { IconVariants } from "../types.js";

const BODY =
  "M8 5H13C15.2091 5 17 6.79086 17 9V15C17 17.2091 15.2091 19 13 19H6C3.79086 19 2 17.2091 2 15V11L8 5Z";
const FOLD = "M8 5V9C8 10.1046 7.10457 11 6 11H2";
const LENS =
  "M17.7135 15.3994C17.2779 15.0335 17.0196 14.5002 17.001 13.9337L17.0012 10.0586C17.0219 9.49493 17.2799 8.96476 17.7135 8.60051L18.7135 7.76051C20.0147 6.6675 21.9999 7.59257 21.9999 9.29192V14.708C21.9999 16.4074 20.0147 17.3324 18.7135 16.2394L17.7135 15.3994Z";
const SOLID_BODY =
  "M10 4H11C13.7614 4 16 6.23858 16 9V15C16 17.7614 13.7614 20 11 20H6C3.23858 20 1 17.7614 1 15V13H7C8.65685 13 10 11.6569 10 10V4Z";
const SOLID_FOLD =
  "M8 5.41421V10C8 10.5523 7.55228 11 7 11H2.41421C1.52331 11 1.07714 9.92286 1.70711 9.29289L6.29289 4.70711C6.92286 4.07714 8 4.52331 8 5.41421Z";

const googleMeet: IconVariants = {
  "Stroke": [
    ["path", {"d":BODY,"stroke":"currentColor","key":"s0"}],
    ["path", {"d":FOLD,"stroke":"currentColor","key":"s1"}],
    ["path", {"d":LENS,"stroke":"currentColor","key":"s2"}],
  ],
  "Solid": [
    ["path", {"d":SOLID_BODY,"fill":"currentColor","key":"s0"}],
    ["path", {"d":SOLID_FOLD,"fill":"currentColor","key":"s1"}],
    ["path", {"d":LENS,"fill":"currentColor","key":"s2"}],
  ],
  "Contrast": [
    ["path", {"d":BODY,"fill":"currentColor","opacity":0.28,"key":"c0"}],
    ["path", {"d":BODY,"stroke":"currentColor","key":"c1"}],
    ["path", {"d":FOLD,"stroke":"currentColor","key":"c2"}],
    ["path", {"d":LENS,"stroke":"currentColor","key":"c3"}],
  ],
  "Duo Stroke": [
    ["path", {"d":LENS,"stroke":"currentColor","opacity":0.28,"key":"d0"}],
    ["path", {"d":FOLD,"stroke":"currentColor","opacity":0.28,"key":"d1"}],
    ["path", {"d":BODY,"stroke":"currentColor","key":"d2"}],
  ],
  "Duo Solid": [
    ["path", {"d":LENS,"stroke":"currentColor","opacity":0.28,"key":"d0"}],
    ["path", {"d":SOLID_BODY,"fill":"currentColor","key":"d1"}],
    ["path", {"d":SOLID_FOLD,"fill":"currentColor","key":"d2"}],
  ],
};

export const GoogleMeet = createPikaIcon("google-meet", googleMeet);
export default GoogleMeet;
