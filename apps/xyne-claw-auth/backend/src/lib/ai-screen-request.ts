/**
 * The AI screen's request transforms (design selection, page selection,
 * open-items context, the /design task prefix) as pure functions, transplanted
 * verbatim from run-stream.ts:643-760 so the canonical run-start and the legacy
 * route share ONE implementation. Malformed input yields "" rather than an
 * error, exactly as the inline code behaved.
 */

export function designSelectionInstructionFor(studioMode: unknown, designSelection: unknown): string {
  const normalizedDesignSelection = (() => {
    if (studioMode !== "design" || !designSelection || typeof designSelection !== "object") return null;
    const value = designSelection as Record<string, unknown>;
    const scope = value["scope"];
    const selector = value["selector"];
    const tagName = value["tagName"];
    if (
      (scope !== "element" && scope !== "component" && scope !== "design-system") ||
      typeof selector !== "string" || !selector.trim() || selector.length > 600 ||
      typeof tagName !== "string" || !tagName.trim() || tagName.length > 80
    ) return null;
    const strings = (input: unknown, limit: number, itemLimit: number): string[] =>
      Array.isArray(input)
        ? input.filter((item): item is string => typeof item === "string").slice(0, limit).map((item) => item.slice(0, itemLimit))
        : [];
    const styles = Object.fromEntries(
      Object.entries(value["styles"] && typeof value["styles"] === "object" ? value["styles"] as Record<string, unknown> : {})
        .filter((entry): entry is [string, string] => typeof entry[1] === "string")
        .slice(0, 30)
        .map(([key, styleValue]) => [key.slice(0, 80), styleValue.slice(0, 240)]),
    );
    return {
      scope,
      selector: selector.trim(),
      tagName: tagName.trim(),
      label: typeof value["label"] === "string" ? value["label"].slice(0, 240) : tagName.trim(),
      id: typeof value["id"] === "string" ? value["id"].slice(0, 160) : undefined,
      classes: strings(value["classes"], 16, 120),
      text: typeof value["text"] === "string" ? value["text"].slice(0, 1200) : "",
      ancestors: strings(value["ancestors"], 6, 600),
      styles,
    };
  })();
  
  return normalizedDesignSelection
    ? [
        "## Design Studio selection (captured by the preview inspector)",
        `- Edit scope: ${normalizedDesignSelection.scope}`,
        `- Stable selector: ${normalizedDesignSelection.selector}`,
        `- Node: ${normalizedDesignSelection.tagName}`,
        `- Label: ${normalizedDesignSelection.label}`,
        ...(normalizedDesignSelection.id ? [`- ID: ${normalizedDesignSelection.id}`] : []),
        ...(normalizedDesignSelection.classes.length ? [`- Classes: ${normalizedDesignSelection.classes.join(" ")}`] : []),
        ...(normalizedDesignSelection.ancestors.length ? [`- Ancestors: ${normalizedDesignSelection.ancestors.join(" -> ")}`] : []),
        ...(normalizedDesignSelection.text ? [`- Current text: ${normalizedDesignSelection.text}`] : []),
        `- Computed styles: ${JSON.stringify(normalizedDesignSelection.styles)}`,
        "Apply the user's instruction to this exact node. For component scope, update the reusable component/pattern behind it. " +
          "For design-system scope, update shared tokens/rules and every semantically matching instance; do not merely patch one inline style.",
      ].join("\n")
    : "";
}

export function openItemsInstructionFor(openItems: unknown): string {
  return (() => {
    if (!openItems || typeof openItems !== "object") return "";
    const value = openItems as { container?: unknown; items?: unknown };
    const rows = Array.isArray(value.items) ? value.items : [];
    const lines = rows
      .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
      .slice(0, 20)
      .map((row) => {
        const title = typeof row["title"] === "string" ? row["title"].slice(0, 200) : "";
        if (!title) return "";
        const kind = typeof row["kind"] === "string" ? row["kind"] : "";
        const url = typeof row["url"] === "string" ? row["url"].slice(0, 500) : "";
        const active = row["active"] === true;
        return `- ${active ? "[open now] " : ""}${title}${kind ? ` (${kind.toLowerCase()})` : ""}${url ? ` — ${url}` : ""}`;
      })
      .filter(Boolean);
    if (lines.length === 0) return "";
    const container = typeof value.container === "string" ? value.container.slice(0, 200) : "";
    const placement = (openItems as { placement?: Record<string, unknown> }).placement;
    const channelId =
      placement && typeof placement["channelId"] === "string" ? placement["channelId"] : "";
    const folderId =
      placement && typeof placement["folderId"] === "string" ? placement["folderId"] : "";
    return [
      "## Open on the user's screen",
      container ? `They are in "${container}".` : "",
      "These are the tabs they have open; the one marked [open now] is what they are looking at:",
      ...lines,
      'When they say "this page", "this doc" or "what is open", they mean that one.',
      channelId && folderId
        ? `Anything you create for them belongs here too: create it with spaces-sdlc-write-artifact create, ` +
          `channelId="${channelId}", trackFolderId="${folderId}" and that folder's trackId, never spaces-create-canvas.`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  })();
}

export function pageSelectionInstructionFor(pageSelection: unknown): string {
  return (() => {
    if (!pageSelection || typeof pageSelection !== "object") return "";
    const value = pageSelection as Record<string, unknown>;
    const text = typeof value["text"] === "string" ? value["text"].trim().slice(0, 4000) : "";
    const url = typeof value["url"] === "string" ? value["url"].trim().slice(0, 2000) : "";
    if (!text || !url) return "";
    const title = typeof value["title"] === "string" ? value["title"].trim().slice(0, 240) : "";
    const intent = value["intent"] === "edit" ? "edit" : "ask";
    return [
      "## Page selection (captured from the workspace browser)",
      `- Page: ${title || url}`,
      `- URL: ${url}`,
      "- Selected passage:",
      text,
      intent === "edit"
        ? "The user picked this passage to change. Apply their instruction to this exact passage using the " +
          "connector tool for this document (for Google Docs, google-docs-edit), anchoring the change on this " +
          "text rather than rewriting the whole document."
        : "The user picked this passage to ask about. This is a page they were reading, not a document you can " +
          "write to, so answer about it rather than trying to edit it. Quote it back only when it helps.",
    ].join("\n");
  })();
}

/** The design-mode task transform (run-stream.ts:758): a design-studio turn is
 *  a /design command unless the user already typed one. Returns undefined when
 *  not in design mode, so callers keep their own default task handling. */
export function designModeTask(studioMode: unknown, task: string): string | undefined {
  if (studioMode !== "design") return undefined;
  const trimmed = task.trim();
  return /^\/design(?:\s|$)/i.test(trimmed) ? trimmed : `/design ${trimmed}`;
}
