import type { ReactElement } from 'react';

import { CanvasesList } from './canvases-list';
import { FilesList } from './files-list';
import { LinksList } from './links-list';
import { ListScreen } from './list-screen';
import { PinnedList } from './pinned-list';

/** The screens the info screen's "In this channel" rows open, one per kind of thing. */
export function FilesScreen(): ReactElement {
  return <ListScreen title='Files'>{page => <FilesList {...page} />}</ListScreen>;
}

export function PinnedScreen(): ReactElement {
  return <ListScreen title='Pinned'>{page => <PinnedList {...page} />}</ListScreen>;
}

export function CanvasesScreen(): ReactElement {
  return <ListScreen title='Canvases'>{page => <CanvasesList {...page} />}</ListScreen>;
}

export function LinksScreen(): ReactElement {
  return <ListScreen title='Links'>{page => <LinksList {...page} />}</ListScreen>;
}
