const STREAMABLE_TYPE = /^(audio|video)\/[\w.+-]+$/i;

export function isStreamableType(mimeType: string): boolean {
  return STREAMABLE_TYPE.test(mimeType);
}
