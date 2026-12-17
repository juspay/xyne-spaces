import { apiInstance } from '../clients/apiClient';
import {
  encryptionReady,
  unwrapCanvasContentKeys,
  type CanvasSession,
} from './contentCipherSocket';

export interface SheetOpenRequest {
  sheetId: string;
  create?: boolean;
  title?: string;
}

interface SheetOpenResponse {
  url: string;
  docId: string;
  authorization?: 'full' | 'read-only';
  ticket: string;
  sheetContentKey: string;
}

/** `POST /api/sheets/open`: a single-use ticket for the sheet's opaque Y-Sweet id, and its key. */
export async function openSheetSession(request: SheetOpenRequest): Promise<CanvasSession> {
  await encryptionReady();
  const { data } = await apiInstance.post<SheetOpenResponse>('/sheets/open', request);
  const { ticket, sheetContentKey, ...token } = data;
  return {
    // `@y-sweet/sdk` types require `baseUrl`; the client only reads `url`.
    token: { ...token, baseUrl: '', token: ticket },
    keys: await unwrapCanvasContentKeys(sheetContentKey, request.sheetId),
    migrationEnabled: false,
  };
}
