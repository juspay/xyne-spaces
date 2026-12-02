import { forwardRef, useId, useMemo } from "react";
import type { SVGProps } from "react";

export interface BrandIconProps extends Omit<SVGProps<SVGSVGElement>, "ref"> {
  /** Width & height in px (or any CSS length). Default 24. */
  size?: number | string;
}

/**
 * A brand logo as a component. Unlike Pikaicons a logo has one form and keeps its own
 * colours; single-colour logos draw in `currentColor`. Gradient ids get a per-instance
 * suffix so two logos on one page never share a <defs> entry.
 */
export function createBrandIcon(
  name: string,
  title: string,
  markup: string,
  viewBox = "0 0 24 24",
) {
  const Component = forwardRef<SVGSVGElement, BrandIconProps>(
    ({ size = 24, className, ...rest }, ref) => {
      const suffix = useId().replace(/:/g, "");
      const html = useMemo(
        () => markup.replace(/(id="|url\(#)([^")]+)/g, `$1$2-${suffix}`),
        [suffix],
      );
      const labelled = rest["aria-label"] != null;
      return (
        <svg
          ref={ref}
          xmlns="http://www.w3.org/2000/svg"
          viewBox={viewBox}
          width={size}
          height={size}
          fill="currentColor"
          fillRule="evenodd"
          role={labelled ? "img" : undefined}
          aria-hidden={labelled ? undefined : true}
          className={["xyne-brand", `xyne-brand-${name}`, className].filter(Boolean).join(" ")}
          data-brand={title}
          {...rest}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    },
  );
  Component.displayName = `Brand${title.replace(/[^a-zA-Z0-9]/g, "")}`;
  return Component;
}
