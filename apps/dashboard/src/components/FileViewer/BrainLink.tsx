import React, { useCallback, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { queries } from '../../zero/queries';
import { apiInstance } from '../../services/clients/apiClient';
import { kbPathFor, type BrainLinkTarget } from './brainMarkdown';

/** A person's Brain root (backend services/brain/brainCollection.ts; @xyne/brain-core BRAIN_SCOPE). */
const BRAIN_SCOPE_TYPE = 'BRAIN';

/**
 * Whether the file open in the KB viewer is in a Brain: the route's collection (the root) has
 * scopeType BRAIN. False anywhere else, e.g. outside the KB file route.
 */
export function useIsBrainCollection(): boolean {
  const { collectionId } = useParams<{ collectionId?: string }>();
  const [collections] = useCachedQuery(queries.collectionById({ id: collectionId ?? '' }), {
    enabled: !!collectionId,
  });
  return !!collectionId && collections?.[0]?.scopeType === BRAIN_SCOPE_TYPE;
}

interface BrainLinkAnswer {
  success: boolean;
  link: { url: string };
}

/**
 * A footnote's source id or a `[[slug]]` link in a Brain page: on click, asks the backend where
 * that file sits in the person's own Brain (GET /vespaSearch/brain/link) and opens it in the KB
 * viewer. Rendered only inside the KB file route (a router is there).
 */
export function BrainLink({
  target,
  children,
}: {
  target: BrainLinkTarget;
  children: React.ReactNode;
}): React.ReactElement {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [opening, setOpening] = useState(false);

  const open = useCallback(
    async (event: React.MouseEvent<HTMLAnchorElement>): Promise<void> => {
      event.preventDefault();
      if (opening) return;
      setOpening(true);
      try {
        const params = target.kind === 'source' ? { sourceId: target.id } : { page: target.id };
        const { data } = await apiInstance.get<BrainLinkAnswer>('/vespaSearch/brain/link', {
          params,
        });
        void navigate(kbPathFor(data.link.url, pathname));
      } catch {
        toast.error(
          target.kind === 'source'
            ? 'This source is no longer in your Brain.'
            : 'This page is not in your Brain yet.',
        );
      } finally {
        setOpening(false);
      }
    },
    [navigate, opening, pathname, target],
  );

  return (
    <a
      href={target.kind === 'source' ? `#brain-source:${target.id}` : `#brain-page:${target.id}`}
      onClick={e => void open(e)}
      data-track-category='FileViewer'
      data-track-name='open-brain-link'
      className={`text-action-primary underline cursor-pointer${opening ? ' opacity-60' : ''}`}
      title={
        target.kind === 'source' ? 'Open the source in your Brain' : 'Open the page in your Brain'
      }
    >
      {children}
    </a>
  );
}
