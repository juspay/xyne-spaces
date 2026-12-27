import { useEffect, useRef, useState } from "react";
import { hasSealedText, withoutSealedTexts } from "../../../../../packages/xyne-claw-shared/src/text-refs";
import { stillApproved } from "./api";

type Params = Record<string, unknown>;

export interface ShownParams {
  params: Params;
  /** Every sealed text is opened, so the action can be approved. */
  allShown: boolean;
  /** From a click: approves this browser when it has to and opens the texts. Throws why they stay shut. */
  show: () => Promise<void>;
}

/** `params` as an approval shows them: opened by `open` where they are sealed. */
export function useShownParams(params: Params | undefined, open: ((params: Params) => Promise<Params>) | undefined): ShownParams {
  const openRef = useRef(open);
  openRef.current = open;
  const [opened, setOpened] = useState<{ from: Params; to: Params } | null>(null);
  const sealed = hasSealedText(params);
  useEffect(() => {
    if (!params || !hasSealedText(params)) return;
    let current = true;
    void (openRef.current?.(params) ?? Promise.resolve(params)).catch(() => params).then((to) => {
      // A click may have opened them meanwhile.
      if (current) setOpened((before) => (before?.from === params && !hasSealedText(before.to) ? before : { from: params, to }));
    });
    return () => { current = false; };
  }, [params]);
  const show = async (): Promise<void> => {
    if (!params) return;
    await stillApproved();
    const to = (await openRef.current?.(params)) ?? params;
    setOpened({ from: params, to });
    if (hasSealedText(to)) throw new Error("Couldn't open this action's text. Try again.");
  };
  const shown = (opened?.from === params ? opened?.to : params) ?? {};
  return { params: withoutSealedTexts(shown), allShown: !sealed || !hasSealedText(shown), show };
}
