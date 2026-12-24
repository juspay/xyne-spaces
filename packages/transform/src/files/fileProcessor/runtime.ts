import process from 'node:process';

/**
 * Settings and logging for the file processor, read from the environment with the same names and
 * defaults as the backend's config (apps/backend/src/config/env.ts), so a deployment configures one
 * set of variables. The file processor runs in the transformer, which cannot import the backend.
 */

const env = (name: string, fallback = ''): string => process.env[name] ?? fallback;
const bool = (name: string, fallback: boolean): boolean => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['true', '1', 'yes', 'on'].includes(raw.trim().toLowerCase());
};
const num = (name: string, fallback: number): number => {
  const parsed = Number(process.env[name]);
  return process.env[name] !== undefined && process.env[name] !== '' && Number.isFinite(parsed) ? parsed : fallback;
};

export const config = {
  litellm: {
    baseUrl: env('LITELLM_BASE_URL'),
    apiKey: env('LITELLM_API_KEY'),
    documentOutlineEnabled: bool('DOCUMENT_OUTLINE_ENABLED', true),
  },
  llm: {
    litellmApiKey: env('LITELLM_API_KEY'),
    litellmBaseUrl: env('LITELLM_BASE_URL'),
    fastModel: env('LITELLM_FAST_MODEL'),
    bestModel: env('LITELLM_BEST_MODEL'),
    imageDescriptionModel: env('IMAGE_DESCRIPTION_MODEL'),
    openaiApiBase: env('OPENAI_API_BASE'),
    openaiApiKey: env('OPENAI_API_KEY'),
  },
  docling: {
    enabled: bool('DOCLING_ENABLED', false),
    baseUrl: env('DOCLING_BASE_URL'),
    healthEndpoint: env('DOCLING_HEALTH_ENDPOINT', '/health'),
    processEndpoint: env('DOCLING_PROCESS_ENDPOINT', '/process-document/'),
    timeoutMs: num('DOCLING_TIMEOUT_MS', 240000),
    healthCacheTtlMs: num('DOCLING_HEALTH_CACHE_TTL_MS', 30000),
    doOcr: bool('DOCLING_DO_OCR', true),
    tempResultsDir: env('DOCLING_TEMP_RESULTS_DIR'),
  },
  doclingScheduler: {
    pageChunkSize: num('DOCLING_PAGE_CHUNK_SIZE', 25),
    storageRoot: env('DOCLING_ASYNC_STORAGE_ROOT', '/tmp/docling-async'),
    keepTempResults: bool('DOCLING_KEEP_TEMP_RESULTS', false),
  },
  pdf: {
    maxPdfPageCount: num('MAX_PDF_PAGE_COUNT', 1000),
    disableFallbacks: bool('PDF_PROCESSING_DISABLE_FALLBACKS', false),
    qpdfTimeoutMs: env('QPDF_TIMEOUT_MS'),
    lightOnOcr: {
      url: env('PDF_LIGHTONOCR_SYNC_URL'),
      timeoutMs: num('PDF_LIGHTONOCR_SYNC_TIMEOUT_MS', 600000),
      enabled: Boolean(env('PDF_LIGHTONOCR_SYNC_URL')),
    },
  },
};

/** Console logger with the backend logger's call shape (message, then optional details). */
export const logger = {
  debug: (message: string, ...details: unknown[]): void => console.debug(message, ...details),
  info: (message: string, ...details: unknown[]): void => console.info(message, ...details),
  warn: (message: string, ...details: unknown[]): void => console.warn(message, ...details),
  error: (message: string, ...details: unknown[]): void => console.error(message, ...details),
};
