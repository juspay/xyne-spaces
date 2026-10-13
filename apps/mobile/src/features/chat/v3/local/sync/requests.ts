/** A page the read side wants synced. `around` is an older and a newer page from the same point. */
export type SyncRequest =
  | { kind: 'older'; from: number }
  | { kind: 'newer'; from: number }
  | { kind: 'around'; at: number };

export type PageStarts = { older: number | null; newer: number | null };

export const pagesOf = (request: SyncRequest | null): PageStarts => {
  if (!request) return { older: null, newer: null };
  if (request.kind === 'around') return { older: request.at, newer: request.at };
  return request.kind === 'older'
    ? { older: request.from, newer: null }
    : { older: null, newer: request.from };
};

export const requestKey = (request: SyncRequest | null): string => {
  if (!request) return '';
  return `${request.kind}:${request.kind === 'around' ? request.at : request.from}`;
};
