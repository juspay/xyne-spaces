import {
  useEffect,
  useState,
  forwardRef,
  useImperativeHandle,
  useMemo,
  useCallback,
  useRef,
} from 'react';
import {
  useCreateBlockNote,
  SuggestionMenuController,
  FormattingToolbarController,
  FilePanelController,
  LinkToolbarController,
  getDefaultReactSlashMenuItems,
  DefaultReactSuggestionItem,
} from '@blocknote/react';
import { Loader2 } from 'lucide-react';
import { BlockNoteView } from '@blocknote/mantine';
import { getDiagramSlashMenuItems } from '@blocknote/diagram-block';
import { getMathSlashMenuItems } from '@blocknote/math-block';
import type {
  Block,
  BlockNoteEditor,
  BlockSchema,
  InlineContentSchema,
  PartialBlock,
  StyleSchema,
} from '@blocknote/core';
import { withCollaboration } from '@blocknote/core/yjs';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import { en } from '@blocknote/core/locales';
import { PresentationModal, usePresentation } from 'blocknote-layout-extensions';

import {
  useCanvasYjsProvider,
  type CollaboratorInfo,
  generateUserColor,
} from '../../../hooks/useCanvasYjsProvider';
import { useAuth } from '../../../hooks/useAuth';
import { isDocumentEmpty, useCanvasDbSnapshot } from '../../../hooks/useCanvasDbSnapshot';
import { useSelf, useUsers, useUsersById, searchUsers } from '../../../hooks/useUsers';
import { Button } from '../../ui/Button';
import { useUserGroups } from '../../../hooks/useUserGroup';
import { logger, Event } from '../../../utils/logger';
import { useZero } from '../../../hooks/useZero';
import type { ReadonlyJSONValue } from '@rocicorp/zero';
import type { CanvasStoredContent } from '@xyne/crypto/canvasBlob';
import { queries } from '../../../zero/queries';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { useCanvasConnectId } from '../../../hooks/useCanvasConnectId';
import {
  resolveFileUrl,
  extractHeadingsFromBlocks,
  scrollToHeading,
} from '../../../utils/canvasUtils';
import {
  exportCanvasAsMarkdown,
  exportCanvasAsPDF,
  type CanvasExportEditor,
} from '../../../utils/canvasExport';
import { apiInstance } from '../../../services/clients/apiClient';
import type { CanvasParticipant, CollaborativeCanvasEditorRef } from '../Canvas.types';
import { filterSuggestionItems } from '@blocknote/core/extensions';
import { getWhiteboardSlashMenuItems } from 'blocknote-layout-extensions';
import { insertGroupMention } from 'blocknote-layout-extensions';
import { buildMentionProps, CanvasMentionContext } from '../CanvasMentionSpec';
import { useCanvasBlockShortcuts, withBlockShortcutBadges } from '../canvasBlockShortcuts';
import { withHeadingsTogether, withUnifiedUpload } from '../canvasSlashMenu';
import {
  canvasSchema,
  canvasLinkOptions,
  canvasTableOptions,
  canvasTiptapOptions,
} from '../canvasSchema';
import { createElement } from 'react';
import { RiGroupLine } from 'react-icons/ri';
import Avatar from '../../ui/Avatar/Avatar';
import { TableOfContents, TocHeading } from '../TableOfContents';
import { CanvasSearch } from '../CanvasSearch/CanvasSearch';
import { CanvasCodeCopyButton } from '../CanvasCodeCopyButton';
import { useCanvasTableFilters } from '../useCanvasTableFilters';
import { useScope, useShortcutById } from '../../../shortcuts';
import { useTheme } from '../../../hooks/useTheme';
import { getUserDisplayName } from '../../../utils/userDisplayName';
import { useSelector } from '@xstate/react';
import { xyneAIActor } from '../../../machines/xyneAIMachine';
import { useCanvasEditorMentionSharing } from '@/hooks/useCanvasEditorMentionSharing';
import { CanvasRole } from '@xyne/shared';
import { CanvasCommentsPanel } from '../CanvasCommentsPanel/CanvasCommentsPanel';
import { AnimatePresence } from 'framer-motion';

import { CanvasInlineCommentThread } from '../CanvasInlineCommentThread/CanvasInlineCommentThread';
import { createCanvasFormattingToolbar } from '../CanvasFormattingToolbar/CanvasFormattingToolbar';
import { CanvasObjectToolbar } from '../CanvasObjectToolbar';
import { CanvasWidthHandles } from '../CanvasWidthHandles';
import { CanvasLinkToolbar, CanvasPastedLinkToolbar } from '../CanvasLinkToolbar';
import { CanvasFilePanel } from '../CanvasFilePanel/CanvasFilePanel';
import { useCanvasCommentEditorBridge } from '../useCanvasCommentEditorBridge';
import { useCanvasTicketEditorBridge } from '../useCanvasTicketEditorBridge';
import { CanvasTicketCreationFlow } from '../CanvasTicketCreationFlow/CanvasTicketCreationFlow';
import { CanvasTicketLinkFlow } from '../CanvasTicketLinkFlow/CanvasTicketLinkFlow';

const DEFAULT_CANVAS_PLACEHOLDER = "Write something, or press '/' for commands";
const RECORDING_SUMMARY_EDITED_TEXT_COLOR = 'recording-summary-edited';
const RECORDING_SUMMARY_TEXT_BLOCK_TYPES = new Set([
  'paragraph',
  'bulletListItem',
  'numberedListItem',
  'checkListItem',
  'toggleListItem',
  'quote',
  'heading',
]);

const buildCanvasDictionary = (placeholder: string): typeof en => ({
  ...en,
  placeholders: {
    ...en.placeholders,
    default: placeholder,
    emptyDocument: placeholder,
  },
});

const canvasDictionary = buildCanvasDictionary(DEFAULT_CANVAS_PLACEHOLDER);

interface CollaborativeCanvasEditorProps {
  canvasId: string;
  channelId?: string | undefined;
  title?: string | undefined;
  editable?: boolean;
  placeholder?: string;
  className?: string;
  onFileUpload?: (file: File) => Promise<string>;
  onChange?: (blocks: PartialBlock[]) => void;
  onSave?: (blocks: PartialBlock[]) => void;
  onCollaboratorsChange?: (collaborators: CollaboratorInfo[]) => void;
  initialLegacyContent?: PartialBlock[] | undefined;
  /** When set, focus and scroll to this block on load (e.g. from activity notification) */
  initialBlockIdToFocus?: string | undefined;
  /** When set with initialBlockIdToFocus, open the matching comment thread on load. */
  initialCommentThreadId?: string | undefined;
  /** Emits the number of open comment threads already loaded by the editor highlight query. */
  onOpenCommentCountChange?: (count: number) => void;
  /** Auto-focus the editor on mount */
  autoFocus?: boolean;
  /** Recording summaries render generated body copy muted; local edits mark touched blocks foreground. */
  trackEditedRecordingSummaryBlocks?: boolean;
  /** Optional preloaded canvas participants to avoid duplicate query */
  canvasParticipants?: CanvasParticipant[] | undefined;
  /** Optional preloaded canvas creator */
  canvasCreatedBy?: string | undefined;
  /** Effective role of current user on this canvas */
  currentUserRole?: CanvasRole | null;
  onShareCanvas?: ((canvasId: string) => void) | undefined;
  /** Scrolls with the document, above its first block. */
  header?: React.ReactNode;
  /** Shows the headings as an "On this page" list on the right. */
  pinnedOutline?: boolean;
}

export const CollaborativeCanvasEditor = forwardRef<
  CollaborativeCanvasEditorRef,
  CollaborativeCanvasEditorProps
>(
  (
    {
      canvasId,
      channelId,
      title,
      editable = true,
      placeholder,
      className = '',
      onFileUpload,
      onChange,
      onSave,
      onCollaboratorsChange,
      initialLegacyContent,
      initialBlockIdToFocus,
      initialCommentThreadId,
      onOpenCommentCountChange,
      autoFocus,
      trackEditedRecordingSummaryBlocks = false,
      canvasParticipants: preloadedParticipants,
      canvasCreatedBy,
      currentUserRole,
      onShareCanvas,
      header,
      pinnedOutline = false,
    },
    ref,
  ) => {
    const [isEditorReady, setIsEditorReady] = useState(false);
    const { user: authUser } = useAuth();
    const selfUser = useSelf();
    const user = selfUser || authUser;
    const { theme } = useTheme();
    const isXyneAIOpen = useSelector(xyneAIActor, state => state.matches('open'));
    const z = useZero();
    const currentUserId = (user?.id as string) || '';
    const connectId = useCanvasConnectId(canvasId);
    const [queriedParticipants = []] = useCachedQuery(
      queries.canvasParticipants({ canvasId, connectId }),
      {
        enabled: Boolean(canvasId) && !preloadedParticipants,
      },
    );
    const canvasParticipants = preloadedParticipants ?? queriedParticipants;
    const currentUserName =
      (user?.name ? String(user.name) : undefined) ||
      (user?.email ? String(user.email).split('@')[0] : undefined) ||
      'Anonymous';
    const currentUserColor = generateUserColor(currentUserId);
    const [canvasRow] = useCachedQuery(queries.getCanvas({ canvasId }), {
      enabled: Boolean(canvasId),
    });
    const rowContent = (
      canvasRow as { content?: CanvasStoredContent | ReadonlyJSONValue } | undefined
    )?.content;

    const {
      docId,
      doc,
      migrationEnabled,
      fragment,
      provider,
      awareness,
      collaborators,
      connectionStatus,
      isReadOnly,
      canEdit,
      connectionFailed,
      isReconnecting,
      reconnect,
    } = useCanvasYjsProvider({
      canvasId,
      userId: currentUserId,
      userName: currentUserName,
      userColor: currentUserColor,
      channelId,
      rowContent,
    });

    useEffect(() => {
      onCollaboratorsChange?.(collaborators);
    }, [collaborators, onCollaboratorsChange]);

    const isCollaborationReady = !!(
      provider &&
      fragment &&
      awareness &&
      connectionStatus === 'connected'
    );

    const hasCollaborationInitializedRef = useRef(false);
    if (isCollaborationReady && !hasCollaborationInitializedRef.current) {
      hasCollaborationInitializedRef.current = true;
    }

    const shouldUseCollaboration = !!fragment;
    const canMountEditor = shouldUseCollaboration;

    const dictionary = useMemo(
      () => (placeholder ? buildCanvasDictionary(placeholder) : canvasDictionary),
      [placeholder],
    );

    const baseEditorOptions = {
      schema: canvasSchema,
      dictionary,
      ...(onFileUpload ? { uploadFile: onFileUpload } : {}),
      resolveFileUrl,
      tables: canvasTableOptions,
      links: canvasLinkOptions,
      _tiptapOptions: canvasTiptapOptions,
    };

    const usersById = useUsersById();
    // The editor keeps its first renderCursor, but Zero and the user list can be replaced later.
    const cursorLookupRef = useRef({ usersById, z });
    cursorLookupRef.current = { usersById, z };

    // Same DOM as BlockNote's default cursor, which it does not export.
    const renderCursor = ({ id }: { id?: unknown }): HTMLElement => {
      const userId = typeof id === 'string' ? id : '';
      const lookup = cursorLookupRef.current;
      const cursorUser = lookup.usersById.get(userId);
      const cursor = document.createElement('span');
      const caret = document.createElement('span');
      const label = document.createElement('span');
      const style = `background-color: ${generateUserColor(userId)}; color: black`;
      cursor.classList.add('bn-collaboration-cursor__base');
      caret.setAttribute('contentedEditable', 'false');
      caret.classList.add('bn-collaboration-cursor__caret');
      caret.setAttribute('style', style);
      label.classList.add('bn-collaboration-cursor__label');
      label.setAttribute('style', style);
      label.textContent = cursorUser?.name || cursorUser?.email?.split('@')[0] || 'Anonymous';
      if (userId && !cursorUser) {
        void lookup.z.run(queries.getUserById({ userId }), { type: 'complete' }).then(
          found => {
            if (found?.name) label.textContent = found.name;
          },
          () => undefined,
        );
      }
      caret.append(label);
      cursor.append('\u2060', caret, '\u2060');
      return cursor;
    };

    const editorOptions =
      shouldUseCollaboration && fragment
        ? withCollaboration({
            ...baseEditorOptions,
            collaboration: {
              fragment,
              user: {
                id: currentUserId,
                name: currentUserName,
                color: currentUserColor,
              },
              renderCursor,
              ...(provider ? { provider } : {}),
            },
          })
        : baseEditorOptions;

    const editor = useCreateBlockNote(editorOptions as Parameters<typeof useCreateBlockNote>[0], [
      canvasId,
      awareness,
      fragment,
      provider,
      shouldUseCollaboration,
    ]);

    // Editor mount marker — log once per canvas when the editor is live, to bound
    // load timing between query complete and an interactive editor.
    const editorMountedIdRef = useRef<string | null>(null);
    useEffect(() => {
      if (!canMountEditor || !editor) return;
      if (editorMountedIdRef.current === canvasId) return;
      editorMountedIdRef.current = canvasId;
      logger.info(Event.CANVAS_EDITOR_MOUNTED, {
        canvasId,
        collaborative: shouldUseCollaboration,
      });
    }, [canMountEditor, editor, canvasId, shouldUseCollaboration]);

    // Presentation state and handlers
    const {
      selectedTheme,
      showPresentation,
      generatedSlides,
      handleThemeChange,
      handlePresent,
      closePresentation,
    } = usePresentation({ editor });

    // Auto-focus the editor on mount if requested (fire only once, cursor at end)
    // BlockNoteView's autoFocus prop is disabled — this effect is the single source of truth.
    const hasAutoFocusedRef = useRef(false);
    const setCursorToEnd = useCallback((): boolean => {
      if (!editor || hasAutoFocusedRef.current || isXyneAIOpen) return true; // already done or nothing to do
      try {
        const editorTyped = editor as unknown as BlockNoteEditor<
          BlockSchema,
          InlineContentSchema,
          StyleSchema
        >;
        const blocks = editorTyped.document;
        if (!blocks || blocks.length === 0) return false;
        const lastBlock = blocks.at(-1);
        if (!lastBlock) return false;
        editorTyped.focus();
        editorTyped.setTextCursorPosition(lastBlock.id, 'end');
        hasAutoFocusedRef.current = true;
        return true;
      } catch {
        return false;
      }
    }, [editor, isXyneAIOpen]);

    useEffect(() => {
      if (!autoFocus || !editor || hasAutoFocusedRef.current || isXyneAIOpen) return;
      // Retry until content is actually present (collab sync / migration may be pending)
      const interval = setInterval(() => {
        if (setCursorToEnd()) {
          clearInterval(interval);
        }
      }, 50);
      return () => clearInterval(interval);
    }, [autoFocus, editor, isXyneAIOpen, setCursorToEnd]);

    // Get custom slash menu items (whiteboard)
    const customSlashItems = useMemo(() => {
      if (!editor) return [];
      const whiteboardItems = getWhiteboardSlashMenuItems(
        editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>,
      );
      const mathItems = getMathSlashMenuItems(
        editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>,
      );
      const diagramItems = getDiagramSlashMenuItems(
        editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>,
      );

      return [...whiteboardItems, ...mathItems, ...diagramItems];
    }, [editor]);

    // Every slash item, each already showing the key that reaches it.
    const allSlashItems = useMemo(() => {
      if (!editor) return [];
      const defaultItems = getDefaultReactSlashMenuItems(
        editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>,
      );
      return withBlockShortcutBadges(
        withHeadingsTogether([...withUnifiedUpload(defaultItems), ...customSlashItems]),
      );
    }, [editor, customSlashItems]);

    const getSlashMenuItems = useCallback(
      (query: string): Promise<DefaultReactSuggestionItem[]> =>
        Promise.resolve(filterSuggestionItems(allSlashItems, query)),
      [allSlashItems],
    );

    useCanvasBlockShortcuts(editor, allSlashItems);

    const users = useUsers();
    const allUserGroups = useUserGroups();

    // Get mention suggestion menu items – event-based: notify on @ selection (blockId for redirect)
    // Users can mention anyone; backend handles permission checks for notifications
    const getMentionItems = useMemo(() => {
      if (!editor) return (): Promise<DefaultReactSuggestionItem[]> => Promise.resolve([]);
      const editorTyped = editor as unknown as BlockNoteEditor<
        BlockSchema,
        InlineContentSchema,
        StyleSchema
      >;
      const onMentionInsert = (params: { type: 'user' | 'group'; id: string; blockId: string }) => {
        if (!canvasId || !title) return;
        // Construct Slack URL using generic redirect route - CanvasRedirectPage will handle redirect
        const path = params.blockId
          ? `redirected?type=canvas&canvasId=${encodeURIComponent(canvasId)}&blockId=${encodeURIComponent(params.blockId)}`
          : `redirected?type=canvas&canvasId=${encodeURIComponent(canvasId)}`;
        const slackUrl = `${window.location.origin}/launch?path=${encodeURIComponent(path)}`;
        apiInstance
          .post(`/canvas/${canvasId}/mentions`, {
            mentionType: params.type,
            mentionId: params.id,
            blockId: params.blockId,
            slackUrl,
          })
          .catch(error => {
            logger.error(Event.CANVAS_MENTION_DEBUG, {
              message: 'Failed to send mention notification',
              error: error instanceof Error ? error.message : String(error),
            });
          });
      };
      return (query: string): Promise<DefaultReactSuggestionItem[]> => {
        const userSearchResults = searchUsers(users, query, 10);
        const customUserItems: DefaultReactSuggestionItem[] = userSearchResults.map(u => {
          const displayName = getUserDisplayName(u);
          const user = {
            id: u.id,
            username: displayName,
            email: u.email ?? '',
            picture: u.picture,
          };
          return {
            title: displayName,
            subtext: u.email ?? '',
            group: 'Users',
            icon: createElement(Avatar, {
              userId: u.id,
              size: 'sm',
              rounded: true,
              showActiveStatus: false,
            }),
            onItemClick: () => {
              logger.info(Event.CANVAS_MENTION_DEBUG, {
                message: 'User mention onItemClick fired',
                canvasId,
                title,
                userId: u.id,
              });
              // Get block id before insert - cursor is in the block that will contain the mention
              let blockId: string | undefined;
              try {
                blockId = editorTyped.getTextCursorPosition().block?.id;
              } catch (e) {
                logger.warn(Event.CANVAS_MENTION_DEBUG, {
                  message: 'getTextCursorPosition failed',
                  error: e instanceof Error ? e.message : String(e),
                });
              }
              editorTyped.insertInlineContent([
                {
                  type: 'mention' as const,
                  props: buildMentionProps({
                    userId: user.id,
                    username: user.username,
                    userEmail: user.email,
                  }),
                } as unknown as Parameters<typeof editorTyped.insertInlineContent>[0][number],
                ' ',
              ]);
              if (blockId && canvasId && title && u.id !== currentUserId) {
                logger.info(Event.CANVAS_MENTION_DEBUG, {
                  message: 'Calling API',
                  blockId,
                  userId: u.id,
                });
                onMentionInsert({ type: 'user', id: u.id, blockId });
              } else {
                logger.warn(Event.CANVAS_MENTION_DEBUG, {
                  message: 'Skipping API - missing',
                  blockId: !!blockId,
                  canvasId: !!canvasId,
                  title: !!title,
                });
              }
            },
          };
        });
        const queryLower = query.toLowerCase().trim();
        // Include all groups, show deactivated indicator
        const filteredGroups = (
          !queryLower
            ? [...allUserGroups].sort((a, b) => a.name.localeCompare(b.name))
            : allUserGroups
                .filter(
                  g =>
                    g.name.toLowerCase().includes(queryLower) ||
                    (g.alias && g.alias.toLowerCase().includes(queryLower)),
                )
                .sort((a, b) => a.name.localeCompare(b.name))
        ).slice(0, 10);
        const groupItems: DefaultReactSuggestionItem[] = filteredGroups.map(g => ({
          title: g.isActive === false ? `${g.name} (Deactivated)` : g.name,
          subtext: g.alias ?? '',
          group: 'Groups',
          icon: createElement(RiGroupLine, {
            size: 18,
            className: g.isActive === false ? 'text-muted-foreground' : undefined,
          }),
          onItemClick: () => {
            const blockId = editorTyped.getTextCursorPosition().block?.id;
            insertGroupMention(editorTyped, { id: g.id, name: g.name, alias: g.alias });
            if (blockId && canvasId && title) {
              onMentionInsert({ type: 'group', id: g.id, blockId });
            }
          },
        }));
        return Promise.resolve([...customUserItems, ...groupItems]);
      };
    }, [
      editor,
      users,
      currentUserId,
      allUserGroups,
      canvasId,
      title,
      canvasParticipants,
      canvasCreatedBy,
    ]);

    useEffect(() => {
      if (!editor) return;

      if (editor.document) {
        setIsEditorReady(true);
      }
    }, [editor]);

    // A replace before the first sync would be merged with, not replace, the doc that arrives.
    // Version restore needs this: a sealed version is written only by this editor.
    const canReplace = isEditorReady && isCollaborationReady;
    const canReplaceRef = useRef(canReplace);
    canReplaceRef.current = canReplace;
    const pendingReplaceRef = useRef<PartialBlock[] | null>(null);
    const replaceNow = useCallback(
      (blocks: PartialBlock[]): void => {
        const editorTyped = editor as unknown as BlockNoteEditor<
          BlockSchema,
          InlineContentSchema,
          StyleSchema
        >;
        const nextBlocks = JSON.parse(JSON.stringify(blocks)) as Parameters<
          typeof editorTyped.replaceBlocks
        >[1];
        editorTyped.replaceBlocks(editorTyped.document, nextBlocks);
      },
      [editor],
    );
    useEffect(() => {
      const pending = pendingReplaceRef.current;
      if (!canReplace || !pending) return;
      pendingReplaceRef.current = null;
      replaceNow(pending);
    }, [canReplace, replaceNow]);

    const replaceDbBlocks = useCallback(
      (blocks: unknown[]): void => replaceNow(blocks as PartialBlock[]),
      [replaceNow],
    );
    const isPreparingCanvas = useCanvasDbSnapshot({
      docId,
      doc,
      provider,
      editor,
      content: rowContent,
      migrationEnabled,
      awareness,
      canWrite: !isReadOnly,
      canEdit,
      ready: canReplace,
      replaceBlocks: replaceDbBlocks,
    });

    const hasMigratedContentRef = useRef(false);

    useEffect(() => {
      if (
        !editor ||
        !isEditorReady ||
        !isCollaborationReady ||
        // A content-encrypted canvas row holds a blob, opened by useCanvasDbSnapshot.
        !Array.isArray(initialLegacyContent) ||
        initialLegacyContent.length === 0 ||
        hasMigratedContentRef.current
      ) {
        return;
      }

      const currentBlocks = editor.document;
      if (isDocumentEmpty(currentBlocks)) {
        editor.replaceBlocks(currentBlocks, initialLegacyContent);
        hasMigratedContentRef.current = true;
        // Reset auto-focus so cursor-at-end logic runs again after content is loaded
        hasAutoFocusedRef.current = false;
      } else {
        hasMigratedContentRef.current = true;
      }
    }, [editor, isEditorReady, isCollaborationReady, initialLegacyContent]);

    const [tocHeadings, setTocHeadings] = useState<TocHeading[]>([]);
    const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const [isSearchOpen, setIsSearchOpen] = useState(false);
    const [isFocused, setIsFocused] = useState(false);

    useCanvasTableFilters(containerRef);
    const getCanvasCommentEditor = useCallback(
      () =>
        editor
          ? (editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>)
          : null,
      [editor],
    );
    const {
      isCommentsOpen,
      setIsCommentsOpen,
      inlineCommentThread,
      activeCommentBlockId,
      activeCommentThreadId,
      activeCommentAnchor,
      refreshCommentHighlights,
      openCommentsForCurrentBlock,
      focusCommentBlock,
      clearActiveCommentAnchor,
      finishInlineCommentDraft,
      closeInlineCommentThread,
      applyCommentAnchorStyle,
      removeCommentAnchorStyle,
    } = useCanvasCommentEditorBridge({
      canvasId,
      containerRef,
      getEditor: getCanvasCommentEditor,
      initialBlockIdToFocus,
      initialCommentThreadId,
      onOpenCommentCountChange,
      ready: isEditorReady,
    });
    const {
      activeTicketAnchor,
      activeTicketAction,
      isTicketChannelArchived,
      openTicketForCurrentSelection,
      openTicketLinkForCurrentSelection,
      closeTicketModal,
      handleTicketCreated,
    } = useCanvasTicketEditorBridge({
      channelId,
      containerRef,
      getEditor: getCanvasCommentEditor,
      ready: isEditorReady,
    });

    // Expose presentation and comment drawer methods via ref
    useImperativeHandle(
      ref,
      () => ({
        handlePresent,
        handleThemeChange,
        getBlocks: () => JSON.parse(JSON.stringify(editor.document)) as PartialBlock[],
        replaceContent: (blocks: PartialBlock[]) => {
          if (canReplaceRef.current) replaceNow(blocks);
          else pendingReplaceRef.current = blocks;
        },
        exportMarkdown: (title: string) =>
          exportCanvasAsMarkdown(
            editor as unknown as CanvasExportEditor,
            title,
            containerRef.current,
          ),
        exportPDF: (title: string) =>
          exportCanvasAsPDF(editor as unknown as CanvasExportEditor, title, containerRef.current),
        toggleComments: () => setIsCommentsOpen(open => !open),
        selectedTheme,
      }),
      [editor, handlePresent, handleThemeChange, replaceNow, selectedTheme, setIsCommentsOpen],
    );

    useScope('canvas', isFocused);

    const extractHeadings = useCallback(() => {
      if (!editor) return;
      const headings = extractHeadingsFromBlocks(
        editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>,
      );
      setTocHeadings(headings);
    }, [editor]);

    const debouncedExtractHeadings = useCallback(() => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        extractHeadings();
      }, 1000);
    }, [extractHeadings]);

    const handleCollaborativeChange = useCallback(() => {
      refreshCommentHighlights();
      debouncedExtractHeadings();
      onChange?.(editor.document as PartialBlock[]);
    }, [debouncedExtractHeadings, editor, onChange, refreshCommentHighlights]);

    const isApplyingRecordingSummaryEditColorRef = useRef(false);
    useEffect(() => {
      if (!editor || !trackEditedRecordingSummaryBlocks || !editable || isReadOnly) return;

      const editorTyped = editor as unknown as BlockNoteEditor<
        BlockSchema,
        InlineContentSchema,
        StyleSchema
      >;

      const unsubscribe = editorTyped.onChange((_changedEditor, context) => {
        if (isApplyingRecordingSummaryEditColorRef.current) return;

        const changedBlocks = context
          .getChanges()
          .filter(change => change.type === 'insert' || change.type === 'update')
          .map(change => change.block)
          .filter(
            (block): block is Block<BlockSchema, InlineContentSchema, StyleSchema> =>
              RECORDING_SUMMARY_TEXT_BLOCK_TYPES.has(String(block.type)) &&
              block.props?.['textColor'] !== RECORDING_SUMMARY_EDITED_TEXT_COLOR,
          );

        if (changedBlocks.length === 0) return;

        isApplyingRecordingSummaryEditColorRef.current = true;
        try {
          changedBlocks.forEach(block => {
            editorTyped.updateBlock(block.id, {
              props: {
                textColor: RECORDING_SUMMARY_EDITED_TEXT_COLOR,
              },
            } as unknown as PartialBlock<BlockSchema, InlineContentSchema, StyleSchema>);
          });
        } finally {
          queueMicrotask(() => {
            isApplyingRecordingSummaryEditColorRef.current = false;
          });
        }
      }, false);

      return unsubscribe;
    }, [editable, editor, isReadOnly, trackEditedRecordingSummaryBlocks]);

    const handleHeadingClick = useCallback((id: string) => {
      scrollToHeading(id, containerRef.current);
    }, []);

    const canvasFormattingToolbar = useMemo(
      () =>
        createCanvasFormattingToolbar(openCommentsForCurrentBlock, {
          ...(canvasId && { canvasId }),
          ...(title && { canvasTitle: title }),
          canComment: editable && !isReadOnly,
          canCreateTicket: editable && !isReadOnly && !isTicketChannelArchived,
          onCreateTicket: openTicketForCurrentSelection,
          onLinkTicket: openTicketLinkForCurrentSelection,
        }),
      [
        canvasId,
        editable,
        isReadOnly,
        isTicketChannelArchived,
        openCommentsForCurrentBlock,
        openTicketLinkForCurrentSelection,
        openTicketForCurrentSelection,
        title,
      ],
    );

    useEffect((): (() => void) | void => {
      if (isEditorReady && editor) {
        const timer = setTimeout(extractHeadings, 100);
        return (): void => clearTimeout(timer);
      }
    }, [isEditorReady, editor, extractHeadings]);

    useEffect(() => {
      return (): void => {
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
        }
      };
    }, []);

    const handleFocusCapture = useCallback(() => {
      setIsFocused(true);
    }, []);

    const handleBlurCapture = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
      const nextTarget = event.relatedTarget as Node | null;
      if (!nextTarget) {
        const activeElement = document.activeElement;
        if (!activeElement || !containerRef.current?.contains(activeElement)) {
          setIsFocused(false);
        }
        return;
      }

      if (!containerRef.current || !containerRef.current.contains(nextTarget)) {
        setIsFocused(false);
      }
    }, []);

    const handleSave = useCallback((): void => {
      if (!onSave || !editor) return;
      onSave(JSON.parse(JSON.stringify(editor.document)) as PartialBlock[]);
    }, [editor, onSave]);

    useShortcutById('canvas.save', handleSave, {
      enabled: Boolean(onSave && editor && editable && !isReadOnly),
    });

    useShortcutById('canvas.search', () => {
      setIsSearchOpen(true);
    });

    const { mentionContextValue } = useCanvasEditorMentionSharing({
      canvasId,
      z,
      canvasParticipants,
      canvasCreatedBy,
      currentUserId,
      currentUserRole: currentUserRole ?? null,
    });

    return (
      <div
        ref={containerRef}
        className={`canvas-surface flex flex-col h-full bg-background overflow-hidden ${className} ${!editable || isReadOnly ? 'read-only-canvas' : ''}`}
        // Disable native browser context menu to prevent conflicts with BlockNote's custom menus (Slash menu, Format menu, etc.)
        onContextMenu={(e): void => e.preventDefault()}
        onFocusCapture={handleFocusCapture}
        onBlurCapture={handleBlurCapture}
        role='application'
        tabIndex={-1}
        data-testid='canvas-editor'
      >
        <div className='relative flex min-h-0 flex-1 overflow-hidden'>
          {(connectionFailed || isReconnecting) && (
            <div
              className='absolute right-3 top-3 z-20 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1 text-xs text-destructive shadow-xs'
              title={
                isReconnecting
                  ? 'Reconnecting to the canvas...'
                  : 'Connection to the canvas failed. Your changes may not be saved.'
              }
            >
              <span className='max-w-[220px] truncate'>
                {isReconnecting ? 'Reconnecting…' : 'Connection failed'}
              </span>
              <Button
                size='sm'
                variant='outline'
                onClick={reconnect}
                disabled={isReconnecting}
                className='h-6 shrink-0 px-2 py-0 text-xs'
              >
                {isReconnecting ? (
                  <span className='flex items-center gap-1'>
                    <Loader2 size={12} className='animate-spin' />
                    Reconnecting
                  </span>
                ) : (
                  'Reconnect'
                )}
              </Button>
            </div>
          )}
          <div
            className='thin-scrollbar relative min-h-0 flex-1 overflow-auto pt-8'
            style={{
              maxWidth: '100%',
              wordBreak: 'break-word',
              overflowWrap: 'break-word',
            }}
          >
            <CanvasWidthHandles surfaceRef={containerRef} />
            {header}
            {isPreparingCanvas && (
              <div className='absolute inset-0 z-10 flex items-center justify-center gap-2 text-sm text-muted-foreground'>
                <Loader2 size={16} className='animate-spin' />
                Preparing canvas…
              </div>
            )}
            <div
              className={`blocknote-editor-wrapper w-full max-w-full ${isPreparingCanvas ? 'invisible' : ''}`}
              aria-hidden={isPreparingCanvas}
              style={{
                wordBreak: 'break-word',
                overflowWrap: 'break-word',
              }}
            >
              {editor && canMountEditor && (
                <CanvasMentionContext.Provider value={mentionContextValue}>
                  <BlockNoteView
                    editor={
                      editor as unknown as BlockNoteEditor<
                        BlockSchema,
                        InlineContentSchema,
                        StyleSchema
                      >
                    }
                    editable={editable && !isReadOnly}
                    theme={theme === 'midnight' ? 'dark' : 'light'}
                    formattingToolbar={false}
                    tableHandles={editable && !isReadOnly}
                    slashMenu={false}
                    linkToolbar={false}
                    filePanel={false}
                    onChange={handleCollaborativeChange}
                  >
                    <FormattingToolbarController formattingToolbar={canvasFormattingToolbar} />
                    <CanvasObjectToolbar
                      onAddComment={openCommentsForCurrentBlock}
                      canComment={editable && !isReadOnly}
                      {...(canvasId && { canvasId })}
                      {...(title && { canvasTitle: title })}
                    />
                    <LinkToolbarController linkToolbar={CanvasLinkToolbar} />
                    <CanvasPastedLinkToolbar />
                    <FilePanelController filePanel={CanvasFilePanel} />
                    <SuggestionMenuController triggerCharacter='/' getItems={getSlashMenuItems} />
                    <SuggestionMenuController triggerCharacter='@' getItems={getMentionItems} />
                  </BlockNoteView>
                </CanvasMentionContext.Provider>
              )}
            </div>
          </div>

          <AnimatePresence>
            {isCommentsOpen && (
              <CanvasCommentsPanel
                canvasId={canvasId}
                channelId={channelId}
                activeBlockId={activeCommentBlockId}
                activeThreadId={activeCommentThreadId}
                activeAnchor={activeCommentAnchor}
                editable={editable && !isReadOnly}
                onClose={() => setIsCommentsOpen(false)}
                onSelectBlock={focusCommentBlock}
                onBeforeCreateThread={applyCommentAnchorStyle}
                onCreateThreadCreated={clearActiveCommentAnchor}
                onShareCanvas={onShareCanvas}
                onCreateThreadFailed={removeCommentAnchorStyle}
              />
            )}
          </AnimatePresence>

          {inlineCommentThread && (
            <CanvasInlineCommentThread
              canvasId={canvasId}
              channelId={channelId}
              {...(inlineCommentThread.mode === 'thread' && {
                thread: inlineCommentThread.thread,
              })}
              {...(inlineCommentThread.mode === 'create' && {
                activeAnchor: inlineCommentThread.anchor,
              })}
              anchorRect={inlineCommentThread.rect}
              editable={editable && !isReadOnly}
              onClose={closeInlineCommentThread}
              onBeforeCreateThread={applyCommentAnchorStyle}
              onCreateThreadCreated={finishInlineCommentDraft}
              onShareCanvas={onShareCanvas}
              onCreateThreadFailed={removeCommentAnchorStyle}
            />
          )}
        </div>

        <CanvasTicketCreationFlow
          anchor={activeTicketAction === 'create' ? activeTicketAnchor : null}
          channelId={channelId}
          onClose={closeTicketModal}
          onTicketCreated={handleTicketCreated}
        />
        <CanvasTicketLinkFlow
          anchor={activeTicketAction === 'link' ? activeTicketAnchor : null}
          onClose={closeTicketModal}
          onTicketSelected={handleTicketCreated}
        />

        {/* Presentation Modal */}
        {showPresentation && (
          <PresentationModal
            slides={generatedSlides}
            theme={selectedTheme}
            onClose={closePresentation}
          />
        )}

        {/* Table of Contents */}
        <TableOfContents
          headings={tocHeadings}
          onHeadingClick={handleHeadingClick}
          pinned={pinnedOutline}
        />

        {/* Search Overlay */}
        {editor && (
          <CanvasSearch
            editor={
              editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>
            }
            containerRef={containerRef}
            isOpen={isSearchOpen}
            onClose={() => setIsSearchOpen(false)}
          />
        )}

        {/* Copy button overlay for code blocks */}
        {editor && (
          <CanvasCodeCopyButton
            containerRef={containerRef}
            editor={
              editor as unknown as BlockNoteEditor<BlockSchema, InlineContentSchema, StyleSchema>
            }
          />
        )}
      </div>
    );
  },
);

CollaborativeCanvasEditor.displayName = 'CollaborativeCanvasEditor';
