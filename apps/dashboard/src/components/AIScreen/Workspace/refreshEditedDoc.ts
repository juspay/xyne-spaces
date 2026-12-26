import { getWorkspaceWebview } from './workspaceBrowserTools';

const EDIT_TOOLS = ['google-docs-edit', 'google-docs-append', 'google-docs-format'];

export function isDocEditTool(toolName: string): boolean {
  const normalized = toolName.toLowerCase();
  return EDIT_TOOLS.some(tool => normalized.includes(tool));
}

export function documentIdFromArgs(args: Record<string, unknown>): string {
  for (const key of ['documentId', 'docId', 'fileId', 'id']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** Reloads the browser tab when it shows the Google Doc an edit just changed, so the edit is seen. */
export function refreshEditedDoc(documentId: string): void {
  const view = getWorkspaceWebview();
  if (!view) return;
  try {
    const currentUrl = view.getURL();
    const host = new URL(currentUrl).hostname.toLowerCase();
    if (host !== 'docs.google.com' && !host.endsWith('.docs.google.com')) return;
    if (documentId && !currentUrl.includes(documentId)) return;
    view.reload();
  } catch {
    // The tab closed meanwhile.
  }
}
