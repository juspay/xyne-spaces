import { useEffect, useRef, type ReactElement } from 'react';
import { useReducedMotion } from 'framer-motion';

const WAVE = {
  delayMs: 80,
  waveMs: 800,
  radius: 880,
  ringWidth: 40,
  dot: 1.1,
  cell: 4,
  freq: 130,
  decay: 260,
  squash: 3.2,
  trough: 0.8,
  dispersion: 0.5,
  originX: 50,
  inkMix: 0.5,
  strength: 0.45,
};
const TAU = Math.PI * 2;

const smoothstep = (from: number, to: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})/i.exec(hex);
  if (!m?.[1]) return null;
  const h = m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1];
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

function hslVarToRgb(name: string): Rgb | null {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const parts = raw.split(/[\s,]+/).map(p => parseFloat(p));
  if (parts.length < 3 || parts.some(p => !Number.isFinite(p))) return null;
  const [h, s, l] = [parts[0]!, parts[1]! / 100, parts[2]! / 100];
  const k = (n: number): number => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map(v => Math.round(v * 255)) as Rgb;
}

export function latticeInk(tint: string | null): string | null {
  if (typeof document === 'undefined') return null;
  const accent = (tint ? hexToRgb(tint) : null) ?? hslVarToRgb('--muted-foreground');
  if (!accent) return null;
  const base = hslVarToRgb('--background') ?? [255, 255, 255];
  const mixed = accent.map((c, i) => Math.round(base[i]! + (c - base[i]!) * WAVE.inkMix));
  return `rgb(${mixed[0]} ${mixed[1]} ${mixed[2]})`;
}

export function ComposerLatticeWave({
  wave,
  ink,
  centreY,
}: {
  wave: number;
  ink: string | null;
  centreY: number;
}): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (wave === 0 || reduceMotion || !canvas || !ink) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    const start = performance.now();
    let frame = 0;
    const draw = (now: number): void => {
      const host = canvas.parentElement;
      const width = host?.clientWidth ?? canvas.clientWidth;
      const height = host?.clientHeight ?? canvas.clientHeight;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      if (
        canvas.width !== Math.round(width * ratio) ||
        canvas.height !== Math.round(height * ratio)
      ) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const elapsed = now - start - WAVE.delayMs;
      const progress = Math.min(1, Math.max(0, elapsed) / WAVE.waveMs);
      const front = progress * WAVE.radius;
      const fade = elapsed < 0 ? 0 : 1 - progress;
      if (fade > 0.005 && width > 0 && height > 0) {
        const {
          cell,
          dot,
          ringWidth,
          freq,
          decay,
          squash,
          trough,
          dispersion,
          radius,
          originX,
          strength,
        } = WAVE;
        const x0 = width / 2 - Math.ceil(width / 2 / cell) * cell;
        const y0 = height / 2 - Math.ceil(height / 2 / cell) * cell;
        ctx.fillStyle = ink;
        for (let y = y0; y <= height; y += cell) {
          const dy = (y - centreY) * squash;
          for (let x = x0; x <= width; x += cell) {
            const dx = x - originX;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const behind = front - dist;
            if (behind < -ringWidth) continue;
            const tail = Math.exp(-Math.max(behind, 0) / decay);
            if (tail < 0.01) continue;
            const ripple =
              trough +
              (1 - trough) *
                (0.5 +
                  0.5 *
                    Math.cos(
                      ((Math.max(behind, 0) * (1 + (front / Math.max(dist, 1) - 1) * dispersion)) /
                        freq) *
                        TAU,
                    ));
            const alpha =
              strength *
              fade *
              smoothstep(-ringWidth, 0, behind) *
              tail *
              ripple *
              (1 / Math.sqrt(1 + (3 * dist) / radius));
            if (alpha < 0.01) continue;
            ctx.globalAlpha = alpha;
            ctx.beginPath();
            ctx.arc(x, y, dot, 0, TAU);
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
      }
      if (progress < 1) frame = requestAnimationFrame(draw);
      else {
        frame = 0;
        ctx.clearRect(0, 0, width, height);
      }
    };
    frame = requestAnimationFrame(draw);
    return (): void => {
      if (frame) cancelAnimationFrame(frame);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [wave, ink, centreY, reduceMotion]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className='pointer-events-none absolute inset-0 size-full'
    />
  );
}
