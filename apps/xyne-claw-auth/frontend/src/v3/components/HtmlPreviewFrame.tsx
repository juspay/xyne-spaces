import { useLayoutEffect, useRef, type ComponentProps, type RefObject } from "react";
import { PREVIEW_PAGE, PREVIEW_SANDBOX, sendToPreview } from "../../lib/previewHtml";

type HtmlPreviewFrameProps = Omit<ComponentProps<"iframe">, "src" | "srcDoc" | "sandbox" | "ref"> & {
  html: string;
  frameRef?: RefObject<HTMLIFrameElement | null>;
};

/** One HTML file on the preview page. The page takes a single file: give the frame a new `key` for new `html`. */
export function HtmlPreviewFrame({ html, frameRef, ...props }: HtmlPreviewFrameProps) {
  const ownRef = useRef<HTMLIFrameElement>(null);
  const ref = frameRef ?? ownRef;

  // A layout effect, so it listens before the page in the frame can ask.
  useLayoutEffect(() => sendToPreview(window, () => ref.current?.contentWindow, html), [html, ref]);

  return (
    <iframe
      {...props}
      ref={ref}
      src={PREVIEW_PAGE}
      sandbox={PREVIEW_SANDBOX}
      referrerPolicy="no-referrer"
    />
  );
}
