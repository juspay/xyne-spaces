import { useCallback, useEffect, useState } from "react";
import { frontendConfig } from "./config";
import type { ConversationSummary } from "./api";
import { chatTitleText, openChatTitles } from "./transit";

/** Opens the listed chats' sealed titles; the returned function gives a title as text, "" while it is sealed. */
export function useChatTitles(chats: ConversationSummary[]): (title: string) => string {
  const [opened, setOpened] = useState(0);
  const sealed = chats.map((c) => c.title).filter((title) => title && !chatTitleText(title)).join();
  useEffect(() => {
    if (!sealed) return;
    openChatTitles(`${frontendConfig.clawApiBaseUrl}/api/v1/agent-chat`, chats)
      .then((any) => any && setOpened((n) => n + 1))
      .catch((err: unknown) => console.warn(`[transit] chat titles not opened: ${String(err)}`));
    // `sealed` names the titles still to open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sealed]);
  // A new function once titles opened, so what is derived from it is computed again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useCallback(chatTitleText, [opened]);
}
