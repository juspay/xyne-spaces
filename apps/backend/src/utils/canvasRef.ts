import { randomBytes } from 'crypto';
import type { CanvasRef } from '@/services/encryption';

/** Keyed canvases in one sealed body, and the nonce every `{{canvasRef:…}}` token of that body carries. */
export type CanvasRefs = { refs: CanvasRef[]; nonce: string };

/** a fresh nonce per sealed body, so a token typed by a user is never filled in. */
export const newCanvasRefNonce = (): string => randomBytes(16).toString('base64url');

export const canvasRefToken = (nonce: string, n: number): string => `{{canvasRef:${nonce}:${n}}}`;

/** A mail attachment body that is one token: the provider message carries it as is. */
export const CANVAS_REF_TOKEN = /^\{\{canvasRef:[A-Za-z0-9_-]{16,64}:\d+\}\}$/;
