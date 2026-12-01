import { useCallback, useMemo, useRef, useState, type ReactElement } from 'react';
import type { Editor } from '@tiptap/react';
import { cn } from '@/utils/classNames';
import type { ActiveTrigger, ContextRef, PickedContext } from '../Composer/Composer.types';
import type { UserTag } from '../Chat/XyneAISidebar/utils/XyneAITypes';
import { refKey } from '../Composer/Composer.utils';
import { ContextMention, mentionRefs } from '../Composer/ComposerEditor';
import { ChannelMenu, MentionPicker, type ComposerMenuHandle } from '../Composer/ComposerMenus';
import type { ProjectEntry, ProjectFolder } from '../Composer/useProjectFiles';

/**
 * The "@" context menu: the AI composer's own picker (channels, people, messages,
 * files, canvases, tickets, calls, apps) and its inline mention pill. The host
 * keeps what is attached and puts `menu` where it should appear (our composer: the
 * lip). As with "/", the list never takes focus; arrows, Enter and Tab are handed
 * to it, and Tab cycles its tabs.
 *
 * After a pick the picker stays open for the next one, searching what is typed
 * after the pill, until Escape, a new line or leaving the text.
 *
 * An item stays attached while a mention of it is in the text: deleting the last
 * one detaches it, a mention that comes back (undo, paste) attaches it again, and
 * picking an attached row again takes it off.
 *
 * Leaving the text hides the picker without ending it; coming back shows it again.
 *
 * "#" lists channels the same way, as a plain menu that closes on a pick.
 */
export function useContextMentions({
  pickedRefs,
  onPick,
  onUnpick,
  projectFolder = null,
}: {
  /** `${kind}:${id}` of everything attached, for the menu's check marks. */
  pickedRefs: ReadonlySet<string>;
  /** Attach an item; false when refused (a cap), so no mention goes in. */
  onPick: (item: PickedContext) => boolean;
  onUnpick: (ref: ContextRef) => void;
  projectFolder?: ProjectFolder | null;
}): {
  /** The picker, kept mounted after its first open so its search survives closing. */
  menu: ReactElement | null;
  /** Whether the picker is showing; the host closes its lip (keeping `menu`) when not. */
  open: boolean;
  /** People mentioned inline, keyed "<Name>" — the AI request's `userTags`. */
  userTags: Record<string, UserTag>;
  /** `${kind}:${id}` of every item mentioned in the text, so a host needn't show it twice. */
  mentioned: ReadonlySet<string>;
  /**
   * Runs a programmatic edit (the host setting or clearing the text) without reading it
   * as the user deleting or adding mentions: nothing is attached or detached.
   */
  quietly: (edit: () => void) => void;
  /** Takes an item's mentions out of the text, quietly; the caller detaches the item. */
  removeMentions: (ref: ContextRef) => void;
  editorProps: {
    triggers: readonly ['@', '#'];
    onReady: (editor: Editor) => void;
    onTriggerChange: (trigger: ActiveTrigger | null) => void;
    onKeyDown: (event: KeyboardEvent) => boolean;
    onDocChange: (editor: Editor) => void;
  };
} {
  const editorRef = useRef<Editor | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<ComposerMenuHandle>(null);
  const [trigger, setTrigger] = useState<ActiveTrigger | null>(null);
  const [focused, setFocused] = useState(false);
  // Escape closes the menu for this "@" only; typing a new one opens it again.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const latest = useRef({ pickedRefs, onPick, onUnpick });
  latest.current = { pickedRefs, onPick, onUnpick };
  /** Mentions in the text as of the last change, to see which one was deleted. */
  const mentionedRef = useRef<Map<string, ContextRef>>(new Map());

  /** Where the open picker's search starts after a pick (no "@" there to find). */
  const sessionFromRef = useRef<number | null>(null);
  const [session, setSession] = useState<ActiveTrigger | null>(null);

  const typed = trigger && trigger.char === '@' && trigger.from !== dismissedAt ? trigger : null;
  const active = typed ?? session;
  const activeRef = useRef(active);
  activeRef.current = active;
  const typedRef = useRef(typed);
  typedRef.current = typed;
  const channel = trigger && trigger.char === '#' && trigger.from !== dismissedAt ? trigger : null;
  const channelRef = useRef(channel);
  channelRef.current = channel;
  const channelMenuRef = useRef<HTMLDivElement>(null);
  /** Set while the host edits the text itself; see `quietly`. */
  const quietRef = useRef(false);

  const [userTags, setUserTags] = useState<Record<string, UserTag>>({});
  const tagsRef = useRef('{}');
  const [mentioned, setMentioned] = useState<ReadonlySet<string>>(() => new Set());
  const mentionedKeysRef = useRef('');

  /** Keeps `userTags` in step with the people mentioned in the text. */
  const syncTags = (editor: Editor): void => {
    const tags: Record<string, UserTag> = {};
    editor.state.doc.descendants(node => {
      if (node.type.name !== ContextMention.name || node.attrs['kind'] !== 'person') return;
      const name = node.attrs['mention'] as string;
      const userId = node.attrs['id'] as string;
      if (name && userId) tags[`<${name}>`] = { name, userId };
    });
    const serialized = JSON.stringify(tags);
    if (serialized !== tagsRef.current) {
      tagsRef.current = serialized;
      setUserTags(tags);
    }
    const keys = mentionRefs(editor.state.doc).map(refKey).sort().join('\n');
    if (keys !== mentionedKeysRef.current) {
      mentionedKeysRef.current = keys;
      setMentioned(new Set(keys ? keys.split('\n') : []));
    }
  };
  const syncTagsRef = useRef(syncTags);
  syncTagsRef.current = syncTags;

  const onDocChange = useCallback((editor: Editor): void => {
    const { doc } = editor.state;
    const now = new Map(mentionRefs(doc).map(r => [refKey(r), r]));
    const before = mentionedRef.current;
    mentionedRef.current = now;
    if (!quietRef.current) {
      before.forEach((ref, key) => {
        if (!now.has(key)) latest.current.onUnpick(ref);
      });
      // Back by undo or paste: attach it again, under the name its pill shows.
      now.forEach((ref, key) => {
        if (before.has(key) || latest.current.pickedRefs.has(key)) return;
        let mention = '';
        doc.descendants(node => {
          if (node.type.name === ContextMention.name && node.attrs['id'] === ref.id) {
            mention = node.attrs['mention'] as string;
          }
        });
        latest.current.onPick({
          ...ref,
          label: mention,
          mention,
          isPrivate: false,
        } as PickedContext);
      });
    }
    syncTagsRef.current(editor);
  }, []);

  /** Deletes every mention of an item from the text. */
  const deleteMentions = useCallback((target: ContextRef): void => {
    const editor = editorRef.current;
    if (!editor) return;
    const ranges: Array<{ from: number; to: number }> = [];
    editor.state.doc.descendants((node, pos) => {
      if (
        node.type.name === ContextMention.name &&
        node.attrs['kind'] === target.kind &&
        node.attrs['id'] === target.id
      ) {
        ranges.push({ from: pos, to: pos + node.nodeSize });
      }
    });
    if (ranges.length === 0) return;
    const tr = editor.state.tr;
    ranges.reverse().forEach(r => tr.delete(r.from, r.to));
    editor.view.dispatch(tr);
  }, []);

  const quietly = useCallback((edit: () => void): void => {
    quietRef.current = true;
    try {
      edit();
    } finally {
      quietRef.current = false;
    }
    // An edit that emitted no update still has to be the new baseline.
    const editor = editorRef.current;
    if (editor) {
      mentionedRef.current = new Map(mentionRefs(editor.state.doc).map(r => [refKey(r), r]));
      syncTagsRef.current(editor);
    }
  }, []);

  const removeMentions = useCallback(
    (target: ContextRef): void => quietly(() => deleteMentions(target)),
    [quietly, deleteMentions],
  );

  const pick = useCallback(
    (item: PickedContext): boolean => {
      const editor = editorRef.current;
      // The "@" picker (typed, or kept open after a pick), else the "#" menu.
      const keepOpen = activeRef.current !== null;
      const current = activeRef.current ?? channelRef.current;
      if (!editor || !current) return false;
      if (latest.current.pickedRefs.has(refKey(item))) {
        // Picking an attached row takes it off: its mentions go, and onDocChange detaches
        // it. One with no mention left (its pill came with the chat) is detached directly.
        const had = mentionedRef.current.has(refKey(item));
        deleteMentions(item);
        if (!had) latest.current.onUnpick({ kind: item.kind, id: item.id });
        return false;
      }
      if (!latest.current.onPick(item)) return false;
      // Seen before it goes in, so onDocChange doesn't attach it a second time.
      mentionedRef.current.set(refKey(item), { kind: item.kind, id: item.id });
      editor
        .chain()
        .focus()
        .insertContentAt({ from: current.from, to: current.to }, [
          {
            type: ContextMention.name,
            attrs: { kind: item.kind, id: item.id, mention: item.mention },
          },
          { type: 'text', text: ' ' },
        ])
        .run();
      if (!keepOpen) return true;
      // Keep picking: the search restarts right after the new pill.
      const caret = editor.state.selection.from;
      sessionFromRef.current = caret;
      setSession({ char: '@', query: '', from: caret, to: caret });
      return true;
    },
    [deleteMentions],
  );

  const endSession = useCallback((): void => {
    sessionFromRef.current = null;
    setSession(null);
  }, []);

  const pickPath = useCallback(
    (entry: ProjectEntry): void => {
      const editor = editorRef.current;
      const current = activeRef.current;
      if (!editor || !current) return;
      const path = entry.kind === 'dir' ? `${entry.path}/` : entry.path;
      editor
        .chain()
        .focus()
        .insertContentAt({ from: current.from, to: current.to }, [
          { type: 'text', text: `@${path} ` },
        ])
        .run();
      endSession();
    },
    [endSession],
  );
  const project = useMemo(
    () => (projectFolder ? { folder: projectFolder, onPickPath: pickPath } : null),
    [projectFolder, pickPath],
  );

  /** Follows the caret while a session is open: what is typed after the pill is the search. */
  const trackSession = useCallback(
    (editor: Editor): void => {
      const from = sessionFromRef.current;
      if (from === null) return;
      const { selection, doc } = editor.state;
      // Blur doesn't end it (the picker hides and comes back); moving the caret away does.
      const text =
        selection.empty && selection.from >= from
          ? doc.textBetween(from, selection.from, '\n')
          : null;
      if (text === null || text.includes('\n') || text.length > 60) {
        endSession();
        return;
      }
      setSession(prev =>
        prev && prev.query === text && prev.to === selection.from
          ? prev
          : { char: '@', query: text, from, to: selection.from },
      );
    },
    [endSession],
  );

  const dismiss = useCallback((): void => {
    // Only a typed "@" stays in the text to reopen itself, so only it is remembered;
    // after a pick there is none, and a new "@" in the same spot must still open.
    const current = typedRef.current;
    if (current) setDismissedAt(current.from);
    endSession();
  }, [endSession]);

  const onTriggerChange = useCallback(
    (next: ActiveTrigger | null): void => {
      setTrigger(next);
      if (!next) setDismissedAt(null);
      // A fresh "@" (or "/") takes over from a session.
      if (next) endSession();
    },
    [endSession],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      const inChannels = channelRef.current;
      if (inChannels) {
        if (event.key === 'Escape') {
          event.preventDefault();
          setDismissedAt(inChannels.from);
          return true;
        }
        const moves =
          event.key === 'ArrowDown' ||
          event.key === 'ArrowUp' ||
          event.key === 'Tab' ||
          (event.key === 'Enter' && !event.shiftKey && !event.isComposing);
        const list = channelMenuRef.current?.querySelector<HTMLElement>('[cmdk-root]');
        if (moves && list?.querySelector('[cmdk-item]')) {
          event.preventDefault();
          list.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: event.key === 'Tab' ? 'Enter' : event.key,
              bubbles: true,
              cancelable: true,
            }),
          );
          return true;
        }
        return false;
      }
      const current = activeRef.current;
      if (!current) return false;
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
        return true;
      }
      if (event.key === 'Tab' && handleRef.current?.cycleTab) {
        event.preventDefault();
        handleRef.current.cycleTab(event.shiftKey);
        return true;
      }
      const navigates =
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        (event.key === 'Enter' && !event.shiftKey && !event.isComposing);
      const root = menuRef.current?.querySelector<HTMLElement>('[cmdk-root]');
      if (navigates && root?.querySelector('[cmdk-item]')) {
        event.preventDefault();
        root.dispatchEvent(
          new KeyboardEvent('keydown', { key: event.key, bubbles: true, cancelable: true }),
        );
        return true;
      }
      // The picker is a search while it is open: Enter with nothing to pick must not send.
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        return true;
      }
      return false;
    },
    [dismiss],
  );

  const onReady = useCallback(
    (editor: Editor): void => {
      editorRef.current = editor;
      setFocused(editor.isFocused);
      editor.on('transaction', () => trackSession(editor));
      editor.on('focus', () => setFocused(true));
      editor.on('blur', () => setFocused(false));
    },
    [trackSession],
  );

  // Like ⌘K, the picker mounts on its first open and then stays, so reopening shows the
  // last results at once instead of searching from nothing. Each open is a new round.
  const open = active !== null && focused;
  const [kept, setKept] = useState(false);
  const [round, setRound] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setKept(true);
      setRound(r => r + 1);
    }
  }

  const channelOpen = channel !== null && focused;
  const channelMenu = channelOpen ? (
    <div
      ref={channelMenuRef}
      role='presentation'
      onMouseDown={e => e.preventDefault()}
      className='text-foreground'
    >
      <ChannelMenu query={channel.query} pickedRefs={pickedRefs} onPick={pick} />
    </div>
  ) : null;

  const picker = kept ? (
    <div
      ref={menuRef}
      // Clicks in the list must not blur the text; the caret stays put.
      role='presentation'
      onMouseDown={e => e.preventDefault()}
      // Closed, it stays mounted but takes no room, so the lip can hold something else.
      hidden={!open}
      // One fixed height for the results whatever the tab or search, so the lip never
      // resizes while picking; longer lists scroll inside it. An empty or loading
      // message sits in the middle of that space.
      className={cn(
        'text-foreground [&_[cmdk-list]]:h-[min(300px,45vh)]',
        '[&_[cmdk-list-sizer]]:flex [&_[cmdk-list-sizer]]:min-h-full [&_[cmdk-list-sizer]]:flex-col',
        '[&_[data-menu-empty]]:my-auto',
      )}
    >
      <MentionPicker
        ref={handleRef}
        // Closed, it settles back on the empty search a new "@" opens with.
        query={active?.query ?? ''}
        pickedRefs={pickedRefs}
        onPick={pick}
        onDismiss={dismiss}
        round={round}
        hideFooter
        project={project}
      />
    </div>
  ) : null;
  const menu =
    picker || channelMenu ? (
      <>
        {picker}
        {channelMenu}
      </>
    ) : null;

  return {
    menu,
    open: open || channelOpen,
    userTags,
    mentioned,
    quietly,
    removeMentions,
    editorProps: {
      triggers: ['@', '#'] as const,
      onReady,
      onTriggerChange,
      onKeyDown,
      onDocChange,
    },
  };
}
