import { logger } from './logger';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import { load as yamlLoad } from 'js-yaml';

import type { TicketCreatedInfo } from '@xyne/shared';
export type { TicketCreatedInfo };

/**
 * Parse frontmatter block at document start
 */
function parseFrontmatter(markdown: string): { data: any; end: number } | null {
  const tree = unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ['yaml'])
    .parse(markdown);

  for (const node of tree.children) {
    if (node.type === 'yaml') {
      try {
        const data = yamlLoad(node.value);
        return {
          data,
          end: node.position?.end.offset || 0,
        };
      } catch (error) {
        logger.error('Failed to parse YAML frontmatter', { error });
        return null;
      }
    }
  }

  return null;
}

// Moved to @xyne/shared (a compose template runs it on sealed message content).
export { replaceTicketSuggestionWithCreated } from '@xyne/shared';

/**
 * Parse ticket-created blocks from markdown frontmatter
 * @param markdown - Markdown content with frontmatter
 * @returns Array of created ticket information
 */
export function parseTicketCreatedBlocks(markdown: string): TicketCreatedInfo[] {
  const frontmatter = parseFrontmatter(markdown);

  if (!frontmatter || !frontmatter.data) {
    return [];
  }

  const created = Array.isArray(frontmatter.data.created) ? frontmatter.data.created : [];
  
  return created
    .map((c: any) => {
      if (c.ticketId && c.xyneId && c.title && c.conversationId && c.createdBy && c.createdAt) {
        return {
          ticketId: c.ticketId,
          xyneId: c.xyneId,
          title: c.title,
          conversationId: c.conversationId,
          createdBy: c.createdBy,
          createdAt: c.createdAt,
        };
      }
      logger.warn('Incomplete ticket-created data:', c);
      return null;
    })
    .filter((t: TicketCreatedInfo | null): t is TicketCreatedInfo => t !== null);
}
