import { ExternalSource } from '@prisma/client';

/**
 * Why a pull ended before its range did:
 * - `resumable`: progress is saved; fetching the same range again continues it.
 * - `restart`: nothing was saved; fetching again starts from the beginning.
 * - `config-error`: fetching again stops the same way until the source is fixed.
 */
export interface RefetchStop {
  kind: 'resumable' | 'restart' | 'config-error';
  reason: string;
}

export interface RefetchResult {
  processed: number;
  newTickets: number;
  skipped: number;
  errors: string[];
  /** Set when the pull ended before its range did. */
  stopped?: RefetchStop;
  /**
   * The run reached `options.slice`'s end with its progress saved; the caller
   * runs the next slice. Counts cover the whole pull so far, not only this slice.
   */
  sliceEnded?: boolean;
  /** Pages fetched by this run. */
  pages?: number;
  /** True error count across the run when `errors` was truncated to its display cap. */
  totalErrors?: number;
}

export interface RefetchOptions {
  startDate?: string;
  endDate?: string;
  targetChannelId?: string;
  dlEmail?: string;
  /**
   * Lets a long pull run as a series of short jobs. The adapter checks it
   * between pages and, once it is due, saves its position and returns with
   * `sliceEnded`. Adapters that finish in one run ignore it.
   */
  slice?: { endsAt: number; signal?: AbortSignal };
}

/**
 * Base class for manual refetch handlers.
 * Each adapter that supports the /refetch endpoint extends this.
 */
export abstract class BaseRefetch {
  abstract refetch(source: ExternalSource, options?: RefetchOptions): Promise<RefetchResult>;
}
