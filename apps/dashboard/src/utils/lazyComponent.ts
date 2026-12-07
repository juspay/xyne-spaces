import {
  Component,
  Suspense,
  createElement,
  lazy,
  type ComponentType,
  type LazyExoticComponent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { logger, Logger } from './logger';

const loadFailures = new WeakSet<object>();

const isLoadFailure = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && loadFailures.has(error);

interface LazyBoundaryProps {
  children?: ReactNode;
  fallback: ReactNode;
  failedFallback: ReactNode;
}

interface LazyBoundaryState {
  failed: boolean;
  error: unknown;
}

class LazyBoundary extends Component<LazyBoundaryProps, LazyBoundaryState> {
  override state: LazyBoundaryState = { failed: false, error: undefined };

  static getDerivedStateFromError(error: unknown): LazyBoundaryState {
    return { failed: true, error };
  }

  override componentDidCatch(error: unknown): void {
    if (!isLoadFailure(error)) return;
    logger.error(Logger.Event.FRONTEND_ERROR, {
      feature: 'lazy-component',
      reason: 'chunk-load-failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }

  override render(): ReactNode {
    if (!this.state.failed) {
      return createElement(Suspense, { fallback: this.props.fallback }, this.props.children);
    }
    if (!isLoadFailure(this.state.error)) throw this.state.error;
    return this.props.failedFallback;
  }
}

type Fallback<P> = ReactNode | ((props: P) => ReactNode);

const renderFallback = <P extends object>(fallback: Fallback<P>, props: P): ReactNode =>
  typeof fallback === 'function' ? fallback(props) : fallback;

export function lazyComponent<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  fallback: Fallback<P> = null,
  failedFallback: Fallback<P> = null,
): ComponentType<P> {
  const create = (): LazyExoticComponent<ComponentType<P>> =>
    lazy(() =>
      load().catch((error: unknown) => {
        if (typeof error === 'object' && error !== null) loadFailures.add(error);
        reset();
        throw error;
      }),
    );
  let Inner = create();
  function reset(): void {
    Inner = create();
  }
  function LazyComponent(props: P): ReactElement {
    return createElement(
      LazyBoundary,
      {
        fallback: renderFallback(fallback, props),
        failedFallback: renderFallback(failedFallback, props),
      },
      createElement(Inner, props),
    );
  }
  return LazyComponent;
}
