// Fixtures for logging.yml, run by `semgrep --test .semgrep/owasp`.
import { reveal, type UnreadableString } from '@xyne/shared';
import { logger } from '@/utils/logger';

export function handle(id: string, content: UnreadableString) {
  // ruleid: owasp-a09-log-revealed-content
  logger.info('draft saved', { id, content: reveal(content) });
  // ruleid: owasp-a09-log-revealed-content
  console.error(`failed for ${reveal(content)}`);
  // ok: owasp-a09-log-revealed-content
  logger.info('draft saved', { id });
}
