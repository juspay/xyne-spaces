import { useEffect, useRef, useState } from "react";
import { hasSealedText, withoutSealedTexts } from "../../../../../packages/xyne-claw-shared/src/text-refs";

type Params = Record<string, unknown>;

/** `params` as an approval shows them: opened by `open` where they are sealed. */
export function useShownParams(params: Params | undefined, open: ((params: Params) => Promise<Params>) | undefined): Params {
  const openRef = useRef(open);
  openRef.current = open;
  const [opened, setOpened] = useState<{ from: Params; to: Params } | null>(null);
  useEffect(() => {
    if (!params || !hasSealedText(params)) return;
    let current = true;
    void (openRef.current?.(params) ?? Promise.resolve(params)).catch(() => params).then((to) => {
      if (current) setOpened({ from: params, to });
    });
    return () => { current = false; };
  }, [params]);
  return withoutSealedTexts((opened?.from === params ? opened?.to : params) ?? {});
}
