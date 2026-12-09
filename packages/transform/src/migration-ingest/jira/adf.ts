/**
 * Jira's Atlassian Document Format (ADF), as Jira returns issue descriptions and comment bodies:
 * rendered to the HTML a Xyne message stores, or to plain text. Pure, so it runs where the text
 * is readable: the transformer, or the backend when the migration gateway is off.
 */

/** A user mention node's attributes. */
export type AdfMention = { id?: string; text?: string; displayName?: string };

/** A user mention resolved to a Xyne user, rendered as a Xyne mention. */
export type ResolvedAdfMention = { userId: string; username: string };

export type AdfRenderOptions = {
  resolveUserMention?: (mention: AdfMention) => ResolvedAdfMention | null;
};

type Mode = { listMode?: boolean; taskMode?: boolean };

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const renderResolvedUserMention = (userId: string, username: string): string => {
  const mentionText = username.startsWith('@') ? username : `@${username}`;
  return `<span class="chat-input-mention" data-mention="true" data-mention-type="user" data-user-id="${escapeHtml(userId)}" data-username="${escapeHtml(username)}">${escapeHtml(mentionText)}</span>`;
};

/** A mention node's attributes as the renderer and the resolver read them. */
export const adfMentionOf = (node: any): AdfMention => {
  const text = node?.attrs?.text || node?.attrs?.displayName || node?.attrs?.id || '';
  return {
    id: typeof node?.attrs?.id === 'string' ? node.attrs.id : undefined,
    text: typeof node?.attrs?.text === 'string' ? node.attrs.text : undefined,
    displayName: typeof text === 'string' ? text : undefined,
  };
};

const inlineToHtml = (node: any, options: AdfRenderOptions): string => {
  if (!node) return '';
  if (typeof node === 'string') return escapeHtml(node);
  if (Array.isArray(node)) return node.map(child => inlineToHtml(child, options)).join('');

  if (node.type === 'text') {
    const marks = Array.isArray(node.marks) ? node.marks : [];
    let html = escapeHtml(typeof node.text === 'string' ? node.text : '');
    for (const mark of marks) {
      switch (mark?.type) {
        case 'link': {
          const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : '';
          if (href) html = `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${html || escapeHtml(href)}</a>`;
          break;
        }
        case 'strong':
          html = `<strong>${html}</strong>`;
          break;
        case 'em':
          html = `<em>${html}</em>`;
          break;
        case 'code':
          html = `<code>${html}</code>`;
          break;
        case 'strike':
          html = `<s>${html}</s>`;
          break;
        case 'underline':
          html = `<u>${html}</u>`;
          break;
        default:
          break;
      }
    }
    return html;
  }

  if (node.type === 'hardBreak') return '<br />';
  if (node.type === 'mention') {
    const mention = adfMentionOf(node);
    const resolved = options.resolveUserMention?.(mention);
    if (resolved?.userId && resolved.username) return renderResolvedUserMention(resolved.userId, resolved.username);
    return escapeHtml(mention.displayName || '');
  }
  if (node.type === 'emoji') return escapeHtml(node.attrs?.text || node.attrs?.shortName || '');
  if (node.type === 'status') return escapeHtml(node.attrs?.text || '');
  if (node.type === 'date') return escapeHtml(node.attrs?.timestamp || '');
  if (node.type === 'inlineCard' || node.type === 'blockCard' || node.type === 'embedCard') {
    const url = node.attrs?.url || '';
    return url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>` : '';
  }
  return Array.isArray(node.content) ? node.content.map((child: any) => inlineToHtml(child, options)).join('') : '';
};

const listToHtml = (items: any[] | undefined, ordered: boolean, options: AdfRenderOptions): string => {
  const tag = ordered ? 'ol' : 'ul';
  const content = Array.isArray(items)
    ? items
        .map(item => {
          if (!item) return '';
          const html = render(item, options, { listMode: true });
          return html ? `<li>${html}</li>` : '';
        })
        .join('')
    : '';
  return content ? `<${tag}>${content}</${tag}>` : '';
};

const taskListToHtml = (items: any[] | undefined, options: AdfRenderOptions): string => {
  const content = Array.isArray(items)
    ? items
        .map(item => {
          if (!item) return '';
          const isDone = item?.attrs?.state === 'DONE';
          const html = render(item, options, { listMode: true, taskMode: true });
          return `<li><input type="checkbox" disabled${isDone ? ' checked' : ''} /> ${html}</li>`;
        })
        .join('')
    : '';
  return content ? `<ul data-jira-task-list="true">${content}</ul>` : '';
};

const tableCellToHtml = (node: any, tagName: 'th' | 'td', options: AdfRenderOptions): string => {
  const content = Array.isArray(node?.content) ? node.content.map((child: any) => render(child, options)).join('') : '';
  return `<${tagName}>${content || '<p></p>'}</${tagName}>`;
};

const render = (node: any, options: AdfRenderOptions, mode: Mode = {}): string => {
  if (!node) return '';
  if (typeof node === 'string') return escapeHtml(node);
  if (Array.isArray(node)) return node.map(child => render(child, options, mode)).join('');

  switch (node.type) {
    case 'doc':
      return Array.isArray(node.content) ? node.content.map((child: any) => render(child, options)).join('') : '';
    case 'paragraph': {
      const content = Array.isArray(node.content) ? node.content.map((child: any) => inlineToHtml(child, options)).join('') : '';
      return mode.listMode ? content : `<p>${content || '<br />'}</p>`;
    }
    case 'heading': {
      const level = typeof node.attrs?.level === 'number' ? Math.min(3, Math.max(1, node.attrs.level)) : 1;
      const content = Array.isArray(node.content) ? node.content.map((child: any) => inlineToHtml(child, options)).join('') : '';
      return `<h${level}>${content}</h${level}>`;
    }
    case 'bulletList':
      return listToHtml(node.content, false, options);
    case 'orderedList':
      return listToHtml(node.content, true, options);
    case 'taskList':
      return taskListToHtml(node.content, options);
    case 'listItem':
    case 'taskItem':
      return Array.isArray(node.content)
        ? node.content.map((child: any) => render(child, options, { listMode: true, taskMode: mode.taskMode })).join('')
        : '';
    case 'codeBlock': {
      const language =
        typeof node.attrs?.language === 'string' && node.attrs.language.trim() ? ` data-language="${escapeHtml(node.attrs.language.trim())}"` : '';
      return `<pre><code${language}>${escapeHtml(adfToText(node).trimEnd())}</code></pre>`;
    }
    case 'blockquote':
    case 'panel': {
      const content = Array.isArray(node.content) ? node.content.map((child: any) => render(child, options)).join('') : '';
      return `<blockquote>${content}</blockquote>`;
    }
    case 'rule':
      return '<hr />';
    case 'table': {
      const rows = Array.isArray(node.content) ? node.content.filter((row: any) => row?.type === 'tableRow') : [];
      const htmlRows = rows
        .map((row: any, rowIndex: number) => {
          const cells = Array.isArray(row.content) ? row.content : [];
          return `<tr>${cells.map((cell: any) => tableCellToHtml(cell, cell?.type === 'tableHeader' || rowIndex === 0 ? 'th' : 'td', options)).join('')}</tr>`;
        })
        .join('');
      return htmlRows ? `<table><tbody>${htmlRows}</tbody></table>` : '';
    }
    default:
      if (Array.isArray(node.content)) return node.content.map((child: any) => render(child, options, mode)).join('');
      return inlineToHtml(node, options);
  }
};

/** `node` (an ADF document or fragment) as HTML; mentions `resolveUserMention` resolves become Xyne mentions. */
export const adfToHtml = (node: unknown, options: AdfRenderOptions = {}): string => render(node, options);

/** `node` as plain text, as a ticket's description stores it. */
export const adfToText = (node: any): string => {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  if (node.type === 'text') {
    const marks = Array.isArray(node.marks) ? node.marks : [];
    const linkMark = marks.find((mark: any) => mark?.type === 'link' && typeof mark?.attrs?.href === 'string');
    if (linkMark?.attrs?.href && node.text && node.text !== linkMark.attrs.href) return `${node.text} (${linkMark.attrs.href})`;
    return node.text || '';
  }
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'inlineCard' || node.type === 'blockCard' || node.type === 'embedCard') return node.attrs?.url || '';
  if (node.type === 'mention') return node.attrs?.text || node.attrs?.displayName || node.attrs?.id || '';
  if (node.type === 'emoji') return node.attrs?.text || node.attrs?.shortName || '';
  if (node.type === 'status') return node.attrs?.text || '';
  if (node.type === 'date') return node.attrs?.timestamp || '';
  const content = Array.isArray(node.content) ? node.content.map(adfToText).join('') : '';
  switch (node.type) {
    case 'paragraph':
    case 'heading':
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
    case 'codeBlock':
      return `${content}\n`;
    case 'listItem':
      return `- ${content}\n`;
    case 'taskItem':
      return `${node.attrs?.state === 'DONE' ? '[x]' : '[ ]'} ${content}\n`;
    default:
      return content;
  }
};

/** Every user mention in `node`, in document order, each once (by id, else by name). */
export const adfMentions = (node: unknown): AdfMention[] => {
  const found = new Map<string, AdfMention>();
  const visit = (n: any): void => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    if (n.type === 'mention') {
      const mention = adfMentionOf(n);
      const key = adfMentionKey(mention);
      if (key && !found.has(key)) found.set(key, mention);
    }
    if (Array.isArray(n.content)) n.content.forEach(visit);
  };
  visit(node);
  return [...found.values()];
};

/** How a mention is looked up once resolved: by Jira account id, else by the name it shows. */
export const adfMentionKey = (mention: AdfMention): string => {
  if (mention.id) return `id:${mention.id}`;
  const name = mention.displayName || mention.text || '';
  return name ? `name:${name}` : '';
};

/** A file embedded in `node` (`media` nodes of type file): what a comment's attachments are matched by. */
export type AdfMediaRef = { mediaId: string; width?: number; height?: number };

export const adfMediaRefs = (node: unknown): AdfMediaRef[] => {
  const refs: AdfMediaRef[] = [];
  const visit = (n: any): void => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    if (n.type === 'media' && n.attrs?.type === 'file' && typeof n.attrs?.id === 'string') {
      refs.push({
        mediaId: n.attrs.id,
        ...(typeof n.attrs.width === 'number' ? { width: n.attrs.width } : {}),
        ...(typeof n.attrs.height === 'number' ? { height: n.attrs.height } : {}),
      });
    }
    if (Array.isArray(n.content)) n.content.forEach(visit);
  };
  visit(node);
  return refs;
};
