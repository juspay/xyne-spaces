import { setTimeout as sleep } from 'node:timers/promises';
import { PermanentAuditError } from './types';

const TRIES = 3;
const TRIES_WHEN_BUSY = 5;

/** A model that did not answer. `status` is its HTTP status; 0 when nothing came back. */
export class ModelError extends Error {
  constructor(
    readonly model: string,
    readonly status: number,
  ) {
    super(status === 0 ? `${model} did not answer` : `${model} answered with status ${status}`);
    this.name = 'ModelError';
  }
}

/** Asks again when the model is busy or down. Any other refusal is final: it would refuse again. */
export async function withRetries<T>(ask: () => Promise<T>): Promise<T> {
  for (let tried = 1; ; tried++) {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      const { model, status } = error;
      if (status === 401 || status === 403) throw new PermanentAuditError(`${model} refused its key (status ${status})`);
      const final = status >= 400 && status < 500 && status !== 429;
      if (final || tried >= (status === 429 ? TRIES_WHEN_BUSY : TRIES)) throw error;
      await sleep(Math.min(8_000, 400 * 2 ** tried) * (0.5 + Math.random()));
    }
  }
}
