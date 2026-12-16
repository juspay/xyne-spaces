import { memo, useMemo, type ReactElement } from 'react';
import { Alert, Linking, Text } from 'react-native';
import { LinkVisibility } from '@xyne/shared';
import type { QueryResultType } from '@rocicorp/zero';

import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { useQuery } from '@/src/hooks/useQuery';
import { isSafeExternalUrl } from '@/src/utils/webViewSecurity';
import { queries } from '@/src/zero/queries';

import { LIST_LINE_TEXT_INSET, ListLine, ListLineDetail } from './list-line';
import { ListEmpty } from './list-empty';
import { LetterTile } from './letter-tile';
import { groupByMonth, MonthSections } from './month-sections';
import type { ListPageProps } from './use-page-limit';
import { LinkGlyph } from '@/src/ui/icons';

type LinkRow = QueryResultType<ReturnType<typeof queries.channelLinks>>[number];

function openLink(url: string): void {
  if (!isSafeExternalUrl(url)) {
    Alert.alert('Unable to open link', url);
    return;
  }
  void Linking.openURL(url).catch(() => Alert.alert('Unable to open link', url));
}

/** "github.com" for "https://www.github.com/x": what a link is called with no title. */
function hostOf(url: string): string {
  const match = /^[a-z]+:\/\/(?:www\.)?([^/?#]+)/i.exec(url);
  return match?.[1] ?? url;
}

/**
 * The conversation's links, newest first, in cards by month.
 * Each is its letter or icon, its title, what it says about itself, and the
 * address to tap.
 */
export function LinksList({ channelId }: ListPageProps): ReactElement {
  const { userID: currentUserId } = useAuthContextValues();
  const [links] = useQuery(queries.channelLinks({ channelId }), { enabled: !!channelId });
  const sections = useMemo(() => groupByMonth(links ?? [], link => link.createdAt), [links]);

  if (sections.length === 0) {
    return (
      <ListEmpty
        icon={LinkGlyph}
        title='No links yet'
        body='Links shared in this conversation will appear here.'
      />
    );
  }

  return (
    <MonthSections
      sections={sections}
      dividerInset={LIST_LINE_TEXT_INSET}
      renderItem={link => (
        <LinkLine key={link.id} link={link} currentUserId={currentUserId ?? ''} />
      )}
    />
  );
}

const LinkLine = memo(function LinkLine({
  link,
  currentUserId,
}: {
  link: LinkRow;
  currentUserId: string;
}): ReactElement {
  const host = hostOf(link.url);
  const title = link.title?.trim() || host;
  const access =
    link.visibility !== LinkVisibility.PERSONAL
      ? null
      : link.createdBy === currentUserId
        ? 'Only you can see this'
        : 'Shared with you';
  return (
    <ListLine
      leading={<LetterTile text={title} imageUri={link.favicon} recyclingKey={link.id} />}
      title={title}
      strong
      alignTop
      accessibilityRole='link'
      onPress={() => openLink(link.url)}
    >
      {link.description?.trim() ? (
        <Text numberOfLines={3} className='text-body-sm font-spaces-normal text-spaces-foreground'>
          {link.description.trim()}
        </Text>
      ) : null}
      <Text
        numberOfLines={1}
        className='text-body-sm font-spaces-normal text-spaces-info-soft-foreground'
      >
        {link.url}
      </Text>
      {access ? <ListLineDetail>{access}</ListLineDetail> : null}
    </ListLine>
  );
});
