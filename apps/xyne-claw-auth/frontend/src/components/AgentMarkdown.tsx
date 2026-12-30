import type { ImgHTMLAttributes } from "react";
import Markdown, { defaultUrlTransform, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

function addressOf(src: string): URL | null {
  try {
    return new URL(src, window.location.href);
  } catch {
    return null;
  }
}

/** An image in the text or of this app is shown; one on another site is a link the reader can open. */
function AgentImage({ src, alt }: ImgHTMLAttributes<HTMLImageElement>) {
  if (typeof src !== "string" || !src) return <>{alt}</>;
  const address = addressOf(src);
  if (!address) return <>{alt}</>;
  if (/^(?:data:image\/|blob:)/i.test(src) || address.origin === window.location.origin) return <img src={src} alt={alt ?? ""} loading="lazy" />;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" title="Images on other sites are not loaded automatically" className="underline">
      {alt ? `Image: ${alt}` : "Image"} ({address.host})
    </a>
  );
}

/** react-markdown's own rule for addresses, plus our citation links and images that are in the text. */
function urlTransform(url: string, key: string): string {
  if (key === "href" && url.startsWith("cite:")) return url;
  if (key === "src" && /^data:image\//i.test(url)) return url;
  return defaultUrlTransform(url);
}

/** Markdown an agent wrote. Images from other sites are shown as links. */
export function AgentMarkdown({ children, components }: Pick<Options, "children" | "components">) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} urlTransform={urlTransform} components={{ ...components, img: AgentImage }}>
      {children}
    </Markdown>
  );
}
