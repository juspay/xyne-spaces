import { useEffect, useRef, type ComponentProps, type RefObject } from "react";
import { PREVIEW_PAGE, sendToPreview } from "../../lib/previewHtml";

type HtmlPreviewFrameProps = Omit<ComponentProps<"iframe">, "src" | "srcDoc" | "sandbox" | "ref"> & {
  html: string;
  frameRef?: RefObject<HTMLIFrameElement | null>;
};

/** One HTML file on the preview page. The page takes a single file: give the frame a new `key` for new `html`. */
export function HtmlPreviewFrame({ html, frameRef, ...props }: HtmlPreviewFrameProps) {
  const ownRef = useRef<HTMLIFrameElement>(null);
  const ref = frameRef ?? ownRef;

  useEffect(() => sendToPreview(() => ref.current?.contentWindow, html), [html, ref]);

  return (
    <iframe
      {...props}
      ref={ref}
      src={PREVIEW_PAGE}
      // Deliberately omit allow-same-origin: the file's scripts execute in an
      // opaque origin and cannot access Claw's cookies or DOM.
      sandbox="allow-scripts allow-forms allow-modals"
      referrerPolicy="no-referrer"
    />
  );
}
