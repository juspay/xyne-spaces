import { AnimatedLegendList } from '@legendapp/list/reanimated';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { EllipsisVertical, ShieldMinus, ShieldPlus, UserX } from 'lucide-react-native';
import { memo, useCallback, useDeferredValue, useMemo, useState, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable, useUniwind } from 'uniwind';

import { cssVar } from '@/src/design-system';
import type { MemberActionId } from '@/src/features/chat/channel-members/channel-member-actions';
import { RemoveMemberSheet } from '@/src/features/chat/channel-members/remove-member-sheet';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { DropdownMenu } from '@/src/ui/dropdown-menu';
import { useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';

import {
  CHANNEL_INFO_CARD_INSET_X,
  CHANNEL_INFO_CARD_RADIUS,
  CHANNEL_INFO_GROUP_TITLE_GAP,
  CHANNEL_INFO_GROUP_TITLE_INSET_X,
  CHANNEL_INFO_PADDING_BOTTOM,
} from '../../../constants/channel-info';
import { PersonFace } from '../../person-face';
import { ListEmpty } from '../list-empty';
import { LIST_LINE_LEADING, LIST_LINE_TEXT_INSET, ListLine, ListLineDetail } from '../list-line';
import { SearchHeader } from '../search-header';
import { searchMembers, useMemberList, type Member } from './use-member-list';
import { PersonGlyph } from '@/src/ui/icons';

/** A row: 8 above and under a 48 face. */
const ROW_HEIGHT = 64;
const FACE = 44;
const MENU_TRIGGER_WIDTH = 40;
/** The list starts this far under the bar. */
const LIST_TOP_GAP = 12;

/** Each action's glyph in a row's menu. */
function actionIcon(id: MemberActionId): typeof ShieldPlus {
  switch (id) {
    case 'make-admin':
      return ShieldPlus;
    case 'remove-admin':
      return ShieldMinus;
    case 'remove':
      return UserX;
  }
}

const keyExtractor = (member: Member): string => member.userId;
const getFixedItemSize = (): number => ROW_HEIGHT;

/**
 * Who is in a conversation, opened from its info screen: one white card of
 * people on the grey screen, the creator and admins first. A tap opens a
 * person's profile; whoever may manage someone gets a menu on their row.
 * Search, in the header, narrows the card to the names that match.
 */
export function MembersScreen(): ReactElement {
  const { channelId = '' } = useLocalSearchParams<{ channelId: string }>();
  const insets = useSafeAreaInsets();
  const { theme } = useUniwind();
  const background = useCSSVariable(cssVar('grouped-background')) as string;
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll } = useGlassHeaderReveal(0);
  const { members, onAction, channel, channelName, memberActions } = useMemberList(channelId);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  // The field stays quick on a big channel; the list catches up.
  const deferredQuery = useDeferredValue(query);
  const shown = useMemo(() => searchMembers(members, deferredQuery), [members, deferredQuery]);
  const filtering = deferredQuery.trim().length > 0;

  const renderItem = useCallback(
    ({ item, index }: { item: Member; index: number }) => (
      <MemberRow
        member={item}
        first={index === 0}
        last={index === shown.length - 1}
        onAction={onAction}
      />
    ),
    [onAction, shown.length],
  );

  return (
    <View style={[styles.fill, { backgroundColor: background }]}>
      {/* The header frosts the list, so the list sits in a target and the header outside it. */}
      <BlurTarget style={styles.fill}>
        <AnimatedLegendList
          data={shown}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          getFixedItemSize={getFixedItemSize}
          estimatedItemSize={ROW_HEIGHT}
          drawDistance={600}
          // Rows hold a menu, so each keeps its own instance; their corners
          // follow where they fall in the card.
          extraData={`${theme}:${shown.length}`}
          onScroll={onScroll}
          keyboardDismissMode='on-drag'
          keyboardShouldPersistTaps='handled'
          showsVerticalScrollIndicator={false}
          style={styles.fill}
          contentContainerStyle={{
            paddingTop: headerHeight + LIST_TOP_GAP,
            paddingBottom: CHANNEL_INFO_PADDING_BOTTOM + insets.bottom,
          }}
          ListHeaderComponent={
            shown.length === 0 ? null : (
              <Text
                accessibilityRole='header'
                className='text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-muted'
                style={styles.count}
              >
                {filtering
                  ? `${shown.length} of ${members.length}`
                  : `${members.length} ${members.length === 1 ? 'member' : 'members'}`}
              </Text>
            )
          }
          ListEmptyComponent={
            filtering ? (
              <ListEmpty
                icon={PersonGlyph}
                title='No one found'
                body={`No member matches "${deferredQuery.trim()}".`}
              />
            ) : (
              <ListEmpty icon={PersonGlyph} title='No members' body='Nobody is in here yet.' />
            )
          }
        />
      </BlurTarget>

      <SearchHeader
        title='Members'
        placeholder='Search members'
        reveal={reveal}
        backgroundColor={background}
        query={query}
        onQueryChange={setQuery}
        searching={searching}
        onSearchingChange={setSearching}
      />

      <RemoveMemberSheet
        isPresented={memberActions.removeTarget !== null}
        memberName={memberActions.removeTarget?.name ?? ''}
        channelName={channelName}
        visibility={channel?.visibility}
        isRemoving={memberActions.isRemoving}
        onDismiss={memberActions.dismissRemove}
        onConfirm={memberActions.confirmRemove}
      />
    </View>
  );
}

type MemberRowProps = {
  member: Member;
  /** Where the row falls in the card: the first and last round its corners. */
  first: boolean;
  last: boolean;
  onAction: (action: MemberActionId, member: Member) => void;
};

/** One person, as a slice of the card: their face, name and role, and their menu. */
const MemberRow = memo(function MemberRow({
  member,
  first,
  last,
  onAction,
}: MemberRowProps): ReactElement {
  const router = useRouter();
  const surface = useCSSVariable(cssVar('grouped-surface')) as string;
  const hairline = useCSSVariable(cssVar('highlight')) as string;
  const subtle = useCSSVariable(cssVar('subtle')) as string;
  const name = member.name || member.userId;
  return (
    <View
      style={[
        styles.slice,
        { backgroundColor: surface },
        first ? styles.sliceFirst : null,
        last ? styles.sliceLast : null,
      ]}
    >
      {first ? null : <View style={[styles.divider, { backgroundColor: hairline }]} />}
      <ListLine
        leading={
          <View style={styles.face}>
            <PersonFace userId={member.userId} size={FACE} radius={FACE / 2} />
          </View>
        }
        title={name}
        trailing={
          member.actions.length === 0 ? null : (
            <DropdownMenu>
              <DropdownMenu.Trigger
                accessibilityLabel={`Manage ${name}`}
                glass={false}
                width={MENU_TRIGGER_WIDTH}
              >
                <EllipsisVertical size={20} color={subtle} />
              </DropdownMenu.Trigger>
              <DropdownMenu.Content>
                {member.actions.map(action => (
                  <DropdownMenu.Item
                    key={action.id}
                    icon={actionIcon(action.id)}
                    destructive={action.destructive}
                    onSelect={() => onAction(action.id, member)}
                  >
                    {action.label}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu>
          )
        }
        onPress={() => router.push(`/profile/${member.userId}`)}
      >
        <ListLineDetail>{member.role}</ListLineDetail>
      </ListLine>
    </View>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  count: {
    paddingHorizontal: CHANNEL_INFO_CARD_INSET_X + CHANNEL_INFO_GROUP_TITLE_INSET_X,
    paddingBottom: CHANNEL_INFO_GROUP_TITLE_GAP,
  },
  slice: { height: ROW_HEIGHT, marginHorizontal: CHANNEL_INFO_CARD_INSET_X, overflow: 'hidden' },
  sliceFirst: {
    borderTopLeftRadius: CHANNEL_INFO_CARD_RADIUS,
    borderTopRightRadius: CHANNEL_INFO_CARD_RADIUS,
  },
  sliceLast: {
    borderBottomLeftRadius: CHANNEL_INFO_CARD_RADIUS,
    borderBottomRightRadius: CHANNEL_INFO_CARD_RADIUS,
  },
  divider: {
    position: 'absolute',
    top: 0,
    left: LIST_LINE_TEXT_INSET,
    right: 0,
    height: 1,
  },
  face: {
    width: LIST_LINE_LEADING,
    height: LIST_LINE_LEADING,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
