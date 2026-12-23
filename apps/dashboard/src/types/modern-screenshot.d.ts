declare module 'modern-screenshot' {
  export interface DomToImageOptions {
    width?: number;
    height?: number;
    scale?: number;
    backgroundColor?: string | null;
    timeout?: number;
    onCreateForeignObjectSvg?: (svg: SVGSVGElement) => void;
  }

  export function domToPng(node: Node, options?: DomToImageOptions): Promise<string>;
}
