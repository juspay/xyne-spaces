import {
  Suspense,
  createElement,
  lazy,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';

export function lazyComponent<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  fallback: ReactNode = null,
): ComponentType<P> {
  const Inner = lazy(load);
  function LazyComponent(props: P): ReactElement {
    return createElement(Suspense, { fallback }, createElement(Inner, props));
  }
  return LazyComponent;
}
