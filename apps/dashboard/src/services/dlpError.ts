// What an API error says, for the DLP calls: the HTTP status and the `code` of the error body.
//
// The API client (services/clients/apiClient.ts) rejects with a plain Error that carries `status`
// and `responseData`, not with an axios error. One path still passes the axios error through (a
// second 401 after a session refresh), so both shapes are read.

type ApiErrorShape = {
  status?: unknown;
  responseData?: unknown;
  response?: { status?: unknown; data?: unknown };
};

const codeOf = (body: unknown): string | undefined => {
  const code = (body as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
};

/** The HTTP status of a failed API call, if the error carries one. */
export const dlpErrorStatus = (error: unknown): number | undefined => {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const shape = error as ApiErrorShape;
  const status = typeof shape.status === 'number' ? shape.status : shape.response?.status;
  return typeof status === 'number' ? status : undefined;
};

/** The `code` of an API error body (`GRANT_EXISTS`, `CANNOT_SHARE`, …), if it has one. */
export const dlpErrorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const shape = error as ApiErrorShape;
  return codeOf(shape.responseData) ?? codeOf(shape.response?.data);
};
