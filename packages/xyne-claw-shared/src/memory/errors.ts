/**
 * Errors raised by the memory layer that callers branch on.
 */

/**
 * A non-2xx answer from Hindsight. The message carries the operation and the
 * status code only: response bodies are never copied into errors, so nothing a
 * backend returns can reach logs or a model through an error message.
 */
export class HindsightRequestError extends Error {
  readonly operation: string;
  readonly status: number;

  constructor(operation: string, status: number) {
    super(`Hindsight ${operation} ${status}: request failed`);
    this.name = "HindsightRequestError";
    this.operation = operation;
    this.status = status;
  }
}

/** HTTP status code carried by a memory error, when it has one. */
export function memoryErrorStatus(err: unknown): number | undefined {
  return err instanceof HindsightRequestError ? err.status : undefined;
}
