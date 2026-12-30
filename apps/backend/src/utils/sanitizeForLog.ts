// Strip control characters (incl. CR/LF) so user-derived text can't forge log lines.
export const sanitizeForLog = (value: string): string =>
  // eslint-disable-next-line no-control-regex
  value.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 200);
