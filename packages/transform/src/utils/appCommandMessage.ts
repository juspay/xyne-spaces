/**
 * What a message shortcut sends an app about the message it was used on: the message's FlowJSON
 * (a flow message) or its text with mentions in command notation. Pure functions of the message
 * content (moved from the backend's commandController), so they run as compose templates next to
 * the plaintext: message content is sealed and the backend never reads it.
 */

/**
 * Extract flowJSON from a message's HTML content.
 * Flow messages store their JSON payload in a `data-flow-json` attribute
 * on a wrapper div, e.g.:
 *   <div data-flow-json="{&quot;version&quot;:&quot;2.0&quot;,...}">Flow JSON</div>
 */
export function extractFlowJSONFromHtml(html: string): Record<string, unknown> | null {
  const match = html.match(/data-flow-json="([^"]*)"/);
  if (!match) return null;
  try {
    const decoded = match[1]
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
    return JSON.parse(decoded) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Resolve user / group mentions from HTML back to the compact notation
 * used by commands (<userid:…> and <groupid:…>).
 *
 * Example HTML:
 *   <span data-user-id="cmq9…">@harimohan.sharma</span>
 * becomes:
 *   <userid:cmq9…>
 */
export function resolveMentionsFromHtml(html: string): string {
  let text = html;
  // Step 1: Replace user mentions with safe placeholders (so they survive HTML stripping)
  text = text.replace(/<[^<>]*data-user-id="([^"]*)"[^<>]*>[^<]*<\/[^<>]*>/g, '___XYNE_USER__$1___');
  // Step 2: Replace group mentions with safe placeholders
  text = text.replace(/<[^<>]*data-group-id="([^"]*)"[^<>]*>[^<]*<\/[^<>]*>/g, '___XYNE_GROUP__$1___');
  // Step 3: Strip any remaining HTML tags
  for (let previous = ''; previous !== text; ) {
    previous = text;
    text = text.replace(/<[^>]+>/g, '');
  }
  // Step 4: Convert placeholders to the final mention notation
  text = text.replace(/___XYNE_USER__(.+?)___/g, '<userid:$1>');
  text = text.replace(/___XYNE_GROUP__(.+?)___/g, '<groupid:$1>');
  return text.trim();
}
