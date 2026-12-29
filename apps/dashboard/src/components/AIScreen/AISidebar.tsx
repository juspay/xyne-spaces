import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type SVGProps,
  type ReactElement,
} from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  ChatPlus,
  ChevronBigDown,
  DeleteDustbin01,
  PencilEdit,
  PinSlant,
  LayoutGridStackDown,
  Notebook,
  Piechart01,
  Settings01,
  ThreeDotsMenuHorizontal,
  ThreeDotsMenuVertical,
  UserShield,
  UserTwo,
  File02Ai,
  FolderArrowRight,
  FolderRemove,
  CheckTickSingle,
  SidebarLeftClose,
  WalletDefault,
} from '@xyne/icons';
import { Download, X } from 'lucide-react';
import { usePlatform } from '../../hooks/usePlatform';
import { useClawAdminAccessQuery } from '../../hooks/useClawAdminAccess';
import { useAuth } from '../../hooks/useAuth';
import { useDailyBriefEnabled } from '../../hooks/useDailyBriefEnabled';
import { toast } from 'sonner';
import {
  useV2SessionsList,
  useV2SessionInvalidator,
  useV2SessionPatcher,
  useV2ChatProjects,
  useV2ChatProjectActions,
} from '../../hooks/useAskAISessionsV2';
import {
  MANUAL_CHAT_TITLE_MAX_CHARS,
  deleteV2Conversation,
  updateV2Conversation,
  type ChatProject,
} from '../../services/XyneAI/XyneAISessionsV2Service';
import { useSelectedAgent } from '../../hooks/useSelectedAgent';
import { Dialog } from '../ui/Dialog/Dialog';
import { ExportChatDialog } from './ExportChatDialog';
import { Button } from '../ui/Button';
import AppNavigator from '../AppNavigator/AppNavigator';
import type { ConversationHistory as ConversationHistoryType } from '../Chat/XyneAISidebar/utils/XyneAITypes';
import { cn } from '../../utils/classNames';
import { UnpinIcon } from '../../assets/icons/UnpinIcon';
import {
  ConversationAgentFilter,
  ConversationListEnd,
  ConversationRowContent,
  useAgentDirectory,
} from './ConversationAgents';
import {
  agentIdentity,
  conversationAgents,
  groupByRecency,
  splitAutoReplies,
} from '../Chat/XyneAISidebar/utils/XyneAIUtils';
import { renderEmoji } from '../../utils/customEmojiUtils';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from '../ui/dropdown-menu';
import { SidebarProjects } from './SidebarProjects/SidebarProjects';
import { DEFAULT_PROJECT_ICON } from './SidebarProjects/SidebarProjects.utils';

const NAV_ITEM_CLASS =
  'flex items-center justify-start gap-3 w-full px-3 py-1.5 text-sm font-medium tracking-[-0.14px] rounded-[10px] border border-transparent transition-colors hover:bg-sidebar-accent';

const NAV_ITEM_IDLE_CLASS = 'text-sidebar-foreground hover:text-sidebar-accent-foreground';

const NAV_ITEM_ACTIVE_CLASS =
  'text-sidebar-accent-foreground bg-sidebar-accent border-sidebar-border';

const LIST_ROW_CLASS =
  'relative flex items-center min-h-[46px] py-1.5 mt-px group rounded-[10px] px-2.5 border border-transparent transition-colors';

const LIST_ROW_ACTIVE_CLASS =
  'text-sidebar-accent-foreground font-medium bg-sidebar-accent border-sidebar-border';

const LIST_ROW_IDLE_CLASS =
  'text-sidebar-foreground hover:text-sidebar-accent-foreground hover:bg-sidebar-accent';

type NavIcon = ComponentType<SVGProps<SVGSVGElement> & { size?: number }>;

export interface AINavItem {
  key: string;
  label: string;
  description: string;
  icon: NavIcon;
  to: string;
  /** Prefix for active matching when `to` points at one sub-route of a section. */
  matchPath?: string;
  /** Analytics name; emitted as data-track-* on the nav link when set. */
  trackName?: string;
  adminOnly?: boolean;
  /** Hidden unless the user has the scheduled morning brief switched on. */
  dailyBriefOnly?: boolean;
  /** Listed under the sidebar's "Usage & settings" menu, so the chat history keeps its room. */
  more?: boolean;
}

export function useVisibleAINavItems(onDailyBriefRoute = false): AINavItem[] {
  const { user } = useAuth();
  const { isAgentAdmin } = useClawAdminAccessQuery(user?.id);
  const { enabled: dailyBriefEnabled } = useDailyBriefEnabled();
  return NAV_ITEMS.filter(
    item =>
      (!item.adminOnly || isAgentAdmin) &&
      (!item.dailyBriefOnly || dailyBriefEnabled === true || onDailyBriefRoute),
  );
}

export const NAV_ITEMS: AINavItem[] = [
  {
    key: 'knowledge',
    label: 'Knowledge',
    description: 'Documents and memories the AI draws on',
    icon: Notebook as NavIcon,
    to: '/ai/knowledge',
  },
  {
    key: 'agent-hub',
    label: 'Agent Hub',
    description: 'Agents, also called bots or AI helpers, with their skills and MCP tools',
    icon: LayoutGridStackDown as NavIcon,
    to: '/ai/library',
  },
  {
    key: 'digital-twin',
    label: 'Digital twin',
    description: 'Your AI double and what it remembers',
    icon: UserTwo as NavIcon,
    to: '/ai/digital-twin',
  },
  {
    key: 'metrics',
    more: true,
    label: 'Metrics',
    description: 'AI usage metrics',
    icon: Piechart01 as NavIcon,
    to: '/ai/metrics',
  },
  {
    key: 'control-panel',
    more: true,
    label: 'Control panel',
    description: 'AI usage and cost',
    icon: WalletDefault as NavIcon,
    to: '/ai/control-panel',
  },
  {
    key: 'settings',
    more: true,
    label: 'Settings',
    description: 'Your AI keys and this computer',
    icon: Settings01 as NavIcon,
    to: '/ai/settings',
  },
  {
    key: 'admin',
    more: true,
    label: 'Admin',
    description: 'AI administration and access requests',
    icon: UserShield as NavIcon,
    to: '/ai/admin',
    adminOnly: true,
  },
  {
    key: 'daily-brief',
    label: 'Morning Brief',
    description: "Today's AI summary of your work",
    icon: File02Ai as NavIcon,
    to: '/ai/daily-brief/today',
    matchPath: '/ai/daily-brief',
    trackName: 'OPEN_DAILY_BRIEF',
    dailyBriefOnly: true,
  },
];

// ═══════════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════════

interface AISidebarProps {
  activeSessionId?: string | undefined;
  onCreateChat: (projectId?: string) => void;
  onSelectSession: (sessionId: string) => void;
  onAccount?: (() => void) | undefined;
  /** External control for mobile drawer */
  mobileOpen?: boolean | undefined;
  onMobileOpenChange?: ((open: boolean) => void) | undefined;
  /** Collapses the sidebar. Lives beside the title like the ticket views
   *  sidebar; the matching expand control is in the thread header. */
  onToggleCollapse?: (() => void) | undefined;
}

// ═══════════════════════════════════════════════════════════════════════════════
// SidebarNavItem
// ═══════════════════════════════════════════════════════════════════════════════

function SidebarNavItem({
  icon: Icon,
  label,
  active = false,
  onClick,
}: {
  icon: NavIcon;
  label: string;
  active?: boolean;
  onClick?: () => void;
}): ReactElement {
  return (
    <button
      type='button'
      onClick={onClick}
      className={cn(NAV_ITEM_CLASS, active ? NAV_ITEM_ACTIVE_CLASS : NAV_ITEM_IDLE_CLASS)}
      data-track-category='XyneAI'
      data-track-name='SIDEBAR_NAV'
      data-track-metadata={JSON.stringify({ label })}
    >
      <span className='flex size-4 shrink-0 items-center justify-center'>
        <Icon className='size-4' aria-hidden />
      </span>
      <span className='block min-w-0 flex-1 truncate text-left'>{label}</span>
    </button>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// SessionHistory (ChatHistory equivalent)
// ═══════════════════════════════════════════════════════════════════════════════

const MARQUEE_PX_PER_SEC = 35;
const MARQUEE_TRAVEL_FRACTION = 0.8;
const MARQUEE_MIN_OVERFLOW_PX = 8;
const MARQUEE_HOVER_RESERVED_PX = 56;

function SessionTitle({ title }: { title: string }): ReactElement {
  const clipRef = useRef<HTMLSpanElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const clip = clipRef.current;
    const text = textRef.current;
    if (!clip || !text) return;

    const apply = (): void => {
      // Measure the CLIP, never the text: on hover the text becomes
      // width:max-content, so measuring it would report zero overflow and
      // cancel the very animation being measured for.
      const hoverWidth = Math.max(0, clip.clientWidth - MARQUEE_HOVER_RESERVED_PX);
      const overflow = Math.max(0, text.scrollWidth - hoverWidth);
      const seconds =
        overflow < MARQUEE_MIN_OVERFLOW_PX
          ? 0
          : overflow / MARQUEE_PX_PER_SEC / MARQUEE_TRAVEL_FRACTION;
      text.style.setProperty('--marquee-duration', `${seconds.toFixed(2)}s`);
    };

    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(clip);
    return () => observer.disconnect();
  }, [title]);

  return (
    <span ref={clipRef} className='sidebar-title-clip min-w-0 flex-1'>
      <span ref={textRef} className='sidebar-title-text' title={title}>
        {title}
      </span>
    </span>
  );
}

/**
 * Whether a chat can be filed into a project.
 *
 * Mirrors isDirectChatConversation in claw-auth, which the conversation PATCH
 * uses to answer 400 "Only direct chats can be moved into a project". A Spaces
 * thread lists one row per agent while membership is keyed by conversation
 * alone, so it cannot be filed — offering the option on those rows only ever
 * produced "Could not move chat".
 */
function canFileSession(session: ConversationHistoryType): boolean {
  return session.sessionId.startsWith('chat-');
}

interface SessionHistoryProps {
  sessions: ConversationHistoryType[];
  activeSessionId?: string | undefined;
  onSelect: (session: ConversationHistoryType) => void;
  onDelete: (session: ConversationHistoryType) => Promise<void>;
  onRename: (session: ConversationHistoryType, title: string) => Promise<void>;
  onTogglePin: (session: ConversationHistoryType, pinned: boolean) => Promise<void>;
  /** Projects offered by the row menu's "Move to project". */
  projects: ChatProject[];
  onMoveToProject: (session: ConversationHistoryType, projectId: string | null) => Promise<void>;
  showEmpty?: boolean;
  /** One-line rows, title only, pin inside the menu */
  compact?: boolean;
}

export function SessionHistory({
  sessions,
  activeSessionId,
  onSelect,
  onDelete,
  onRename,
  onTogglePin,
  projects,
  onMoveToProject,
  showEmpty = true,
  compact = false,
}: SessionHistoryProps): ReactElement | null {
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [openDropdownId, setOpenDropdownId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const commitRename = (session: ConversationHistoryType): void => {
    const next = renameDraft.trim();
    setRenamingId(null);
    if (!next || next === session.title) return;
    void onRename(session, next);
  };

  const pendingSession = sessions.find(s => s.id === pendingDeleteId) ?? null;
  const exportingSession = sessions.find(s => s.id === exportingId) ?? null;

  /** Ignored while the request is in flight so the dialog can't vanish mid-delete. */
  const closeDeleteDialog = (): void => {
    if (isDeleting) return;
    setPendingDeleteId(null);
  };

  const confirmDelete = async (): Promise<void> => {
    if (!pendingSession) return;
    setIsDeleting(true);
    try {
      await onDelete(pendingSession);
      setPendingDeleteId(null);
    } finally {
      setIsDeleting(false);
    }
  };

  if (sessions.length === 0 && !showEmpty) {
    return null;
  }

  if (sessions.length === 0) {
    return (
      <div className='px-3 pt-8 text-center'>
        <div className='mx-auto mb-3 flex size-10 items-center justify-center rounded-full bg-sidebar-accent'>
          <ChatPlus className='size-4 text-sidebar-foreground' aria-hidden />
        </div>
        <p className='text-sm text-sidebar-accent-foreground'>No chats yet</p>
        <p className='mt-1 text-xs text-sidebar-foreground'>
          Start a new chat above to see it here.
        </p>
      </div>
    );
  }

  return (
    <>
      <ul className='flex flex-col'>
        {sessions.map(session => {
          const isActive = session.sessionId === activeSessionId;

          return (
            <li key={session.id}>
              <div
                className={cn(
                  LIST_ROW_CLASS,
                  isActive ? LIST_ROW_ACTIVE_CLASS : LIST_ROW_IDLE_CLASS,
                  compact && 'mt-0 min-h-9 border-0 px-3 py-0 font-normal',
                  (compact || openDropdownId === session.id) && 'sidebar-title-static',
                )}
              >
                {renamingId === session.id ? (
                  <input
                    autoFocus
                    maxLength={MANUAL_CHAT_TITLE_MAX_CHARS}
                    value={renameDraft}
                    onChange={e => setRenameDraft(e.target.value)}
                    onBlur={() => commitRename(session)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitRename(session);
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setRenamingId(null);
                      }
                    }}
                    className='min-w-0 flex-1 self-stretch bg-transparent pr-1 text-sm outline-hidden'
                    aria-label='Rename chat'
                    data-track-category='XyneAI'
                    data-track-name='RENAME_SESSION_INPUT'
                  />
                ) : (
                  <button
                    type='button'
                    onClick={() => onSelect(session)}
                    aria-label={`Open chat: ${session.title}`}
                    className={cn(
                      'flex min-w-0 flex-1 items-center self-stretch pr-1 text-left text-sm transition-[padding] group-hover:pr-14',
                      openDropdownId === session.id && 'pr-14',
                      compact && 'group-hover:pr-7',
                      compact && openDropdownId === session.id && 'pr-7',
                    )}
                    data-track-category='XyneAI'
                    data-track-name='SELECT_SESSION'
                  >
                    {compact ? (
                      <SessionTitle title={session.title} />
                    ) : (
                      <ConversationRowContent
                        conversation={session}
                        title={<SessionTitle title={session.title} />}
                        ringClassName={isActive ? 'ring-sidebar-accent' : 'ring-sidebar'}
                      />
                    )}
                  </button>
                )}
                <span
                  className={cn(
                    'pointer-events-none absolute right-2 flex items-center gap-1 group-hover:pointer-events-auto group-focus-within:pointer-events-auto',
                    openDropdownId === session.id && 'pointer-events-auto',
                    renamingId === session.id && 'invisible pointer-events-none',
                  )}
                >
                  <button
                    type='button'
                    onClick={e => {
                      e.stopPropagation();
                      void onTogglePin(session, !session.isStarred);
                    }}
                    className={cn(
                      'flex shrink-0 items-center justify-center rounded-md p-1 opacity-0 transition-opacity hover:bg-sidebar-accent focus-visible:opacity-100 group-hover:opacity-100',
                      openDropdownId === session.id && 'opacity-100',
                      compact && 'hidden',
                    )}
                    aria-label={session.isStarred ? 'Unpin chat' : 'Pin chat'}
                    title={session.isStarred ? 'Unpin' : 'Pin'}
                    data-track-category='XyneAI'
                    data-track-name='TOGGLE_PIN_SESSION'
                    data-track-metadata={JSON.stringify({
                      surface: 'page',
                      conversationId: session.sessionId,
                      pinned: !session.isStarred,
                    })}
                  >
                    {session.isStarred ? (
                      <UnpinIcon className='h-3.5 w-3.5 shrink-0' />
                    ) : (
                      <PinSlant size={14} className='shrink-0' aria-hidden />
                    )}
                  </button>
                  {/* DropdownMenu rather than Popover, so "Move to project" is a
                      hover submenu — the same interaction as "Move to section"
                      on a channel row. */}
                  <DropdownMenu
                    open={openDropdownId === session.id}
                    onOpenChange={(open: boolean) => setOpenDropdownId(open ? session.id : null)}
                  >
                    <DropdownMenuTrigger asChild>
                      <button
                        type='button'
                        className={cn(
                          'flex shrink-0 items-center justify-center rounded-md p-1 opacity-0 transition-opacity hover:bg-sidebar-accent focus-visible:opacity-100 group-hover:opacity-100',
                          openDropdownId === session.id && 'opacity-100',
                        )}
                        aria-label='Chat options'
                        data-track-category='XyneAI'
                        data-track-name='OPEN_SESSION_MENU'
                      >
                        <ThreeDotsMenuVertical size={14} className='shrink-0' aria-hidden />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align='end'
                      onCloseAutoFocus={e => e.preventDefault()}
                      className='min-w-[180px]'
                    >
                      <DropdownMenuItem
                        className='gap-2'
                        onClick={() => {
                          setRenameDraft(session.title);
                          setRenamingId(session.id);
                        }}
                        data-track-category='XyneAI'
                        data-track-name='RENAME_SESSION'
                        data-track-metadata={JSON.stringify({
                          surface: 'page',
                          conversationId: session.sessionId,
                        })}
                      >
                        <PencilEdit size={14} className='shrink-0' aria-hidden />
                        <span className='flex-1'>Rename</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className='gap-2'
                        onClick={() => void onTogglePin(session, !session.isStarred)}
                        data-track-category='XyneAI'
                        data-track-name='PIN_SESSION'
                        data-track-metadata={JSON.stringify({
                          surface: 'page',
                          conversationId: session.sessionId,
                          pinned: !session.isStarred,
                        })}
                      >
                        {session.isStarred ? (
                          <UnpinIcon className='h-3.5 w-3.5 shrink-0' />
                        ) : (
                          <PinSlant size={14} className='shrink-0' aria-hidden />
                        )}
                        <span className='flex-1'>{session.isStarred ? 'Unpin' : 'Pin'}</span>
                      </DropdownMenuItem>
                      {canFileSession(session) && (
                        <DropdownMenuSub>
                          <DropdownMenuSubTrigger className='gap-2'>
                            <FolderArrowRight size={14} className='shrink-0' aria-hidden />
                            <span className='flex-1'>Move to project</span>
                          </DropdownMenuSubTrigger>
                          <DropdownMenuSubContent>
                            {projects.length === 0 ? (
                              <DropdownMenuItem disabled>No projects yet</DropdownMenuItem>
                            ) : (
                              projects.map(project => (
                                <DropdownMenuItem
                                  key={project.id}
                                  className='gap-2'
                                  onClick={() => void onMoveToProject(session, project.id)}
                                  data-track-category='XyneAI'
                                  data-track-name='MOVE_TO_PROJECT'
                                  data-track-metadata={JSON.stringify({
                                    surface: 'page',
                                    projectId: project.id,
                                  })}
                                >
                                  <span className='shrink-0' aria-hidden>
                                    {renderEmoji(
                                      project.icon ?? DEFAULT_PROJECT_ICON,
                                      'w-4 h-4',
                                      'text-sm',
                                    )}
                                  </span>
                                  <span className='flex-1 truncate'>{project.name}</span>
                                  {session.projectId === project.id && (
                                    <CheckTickSingle size={14} className='shrink-0' aria-hidden />
                                  )}
                                </DropdownMenuItem>
                              ))
                            )}
                          </DropdownMenuSubContent>
                        </DropdownMenuSub>
                      )}
                      {canFileSession(session) && session.projectId && (
                        <DropdownMenuItem
                          className='gap-2'
                          onClick={() => void onMoveToProject(session, null)}
                          data-track-category='XyneAI'
                          data-track-name='REMOVE_FROM_PROJECT'
                        >
                          <FolderRemove size={14} className='shrink-0' aria-hidden />
                          <span className='flex-1'>Remove from project</span>
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        className='gap-2'
                        onClick={() => setExportingId(session.id)}
                        data-track-category='XyneAI'
                        data-track-name='OPEN_EXPORT_SESSION'
                        data-track-metadata={JSON.stringify({
                          surface: 'page',
                          conversationId: session.sessionId,
                        })}
                        data-testid='export-session'
                      >
                        <Download className='size-3.5 shrink-0' aria-hidden />
                        <span className='flex-1'>Export</span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className='gap-2 text-destructive focus:text-destructive'
                        onClick={() => setPendingDeleteId(session.id)}
                        data-track-category='XyneAI'
                        data-track-name='DELETE_SESSION'
                        data-track-metadata={JSON.stringify({
                          surface: 'page',
                          conversationId: session.sessionId,
                        })}
                      >
                        <DeleteDustbin01 size={14} className='shrink-0' aria-hidden />
                        <span className='flex-1'>Delete</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      {exportingSession && (
        <ExportChatDialog
          conversationId={exportingSession.sessionId}
          title={exportingSession.title}
          agentSlugs={conversationAgents(exportingSession)}
          defaultAgentSlug={exportingSession.agentSlug}
          onClose={() => setExportingId(null)}
        />
      )}

      {pendingSession && (
        <Dialog
          open
          onOpenChange={open => {
            if (!open) closeDeleteDialog();
          }}
          title='Delete chat?'
          description={`Delete the chat "${pendingSession.title || 'Untitled'}"? This can't be undone.`}
          className='max-w-[420px] p-0'
          testId='delete-session-dialog'
        >
          <div>
            <div className='flex items-start justify-between gap-3 px-5 py-4'>
              <h2 className='pr-2 text-base font-semibold leading-tight text-foreground'>
                Delete chat?
              </h2>
              <button
                type='button'
                onClick={closeDeleteDialog}
                className='shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
                aria-label='Close'
                data-track-category='XyneAI'
                data-track-name='CLOSE_DELETE_SESSION_DIALOG'
              >
                <X className='size-4' aria-hidden />
              </button>
            </div>
            <p className='px-5 pb-5 text-sm leading-relaxed text-foreground'>
              <span className='font-semibold'>{pendingSession.title || 'Untitled'}</span> will be
              deleted for good. This can&apos;t be undone.
            </p>
            <div className='flex justify-end gap-2 px-5 pb-4'>
              <Button
                variant='outline'
                onClick={closeDeleteDialog}
                disabled={isDeleting}
                data-track-category='XyneAI'
                data-track-name='CANCEL_DELETE_SESSION'
              >
                Cancel
              </Button>
              <Button
                variant='destructive'
                trackId='ai_delete_session'
                loading={isDeleting}
                onClick={() => void confirmDelete()}
                data-track-category='XyneAI'
                data-track-name='CONFIRM_DELETE_SESSION'
                data-track-metadata={JSON.stringify({
                  surface: 'page',
                  conversationId: pendingDeleteId,
                })}
              >
                Delete
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// Main AISidebar Export
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * What a chat row does: open, delete, rename, pin, move to a project. Shared by Ask AI's
 * sidebar and Xyne Oats's chat list; spread the result into `SessionHistory`.
 */
export function useSessionRowActions({
  activeSessionId,
  onSelectSession,
  onCreateChat,
}: {
  activeSessionId?: string | undefined;
  onSelectSession: (sessionId: string) => void;
  onCreateChat: () => void;
}): Pick<
  SessionHistoryProps,
  | 'activeSessionId'
  | 'projects'
  | 'onSelect'
  | 'onDelete'
  | 'onRename'
  | 'onTogglePin'
  | 'onMoveToProject'
> {
  const { setSelectedAgentSlug } = useSelectedAgent();
  const { invalidateSessions: invalidateV2Sessions } = useV2SessionInvalidator();
  const { patchSession } = useV2SessionPatcher();
  const { projects } = useV2ChatProjects();
  const { moveChatToProject } = useV2ChatProjectActions();

  // Every action names the row's own agent: a Spaces thread is listed once per
  // agent and its rename/pin/delete are per agent; for a direct chat the server
  // resolves the conversation whichever agent is named.
  const rowAgentSlug = (session: ConversationHistoryType): string | null =>
    session.agentSlug ?? null;

  return {
    activeSessionId,
    projects,
    onSelect: session => {
      // Continue with the agent this chat was last with, so the next message
      // doesn't silently switch it to whichever agent was picked before.
      if (session.agentSlug) {
        setSelectedAgentSlug(session.agentSlug === 'ask-ai' ? null : session.agentSlug);
      }
      onSelectSession(session.sessionId);
    },
    onDelete: async session => {
      try {
        await deleteV2Conversation(session.sessionId, rowAgentSlug(session));
        if (session.sessionId === activeSessionId) onCreateChat();
      } finally {
        invalidateV2Sessions();
      }
    },
    onRename: async (session, title) => {
      const rollback = patchSession(session.id, { title, titleGenerated: true });
      try {
        await updateV2Conversation(session.sessionId, { title }, rowAgentSlug(session));
        invalidateV2Sessions();
      } catch {
        rollback();
        toast.error('Could not rename chat');
      }
    },
    onTogglePin: async (session, pinned) => {
      const rollback = patchSession(session.id, { isStarred: pinned });
      try {
        await updateV2Conversation(session.sessionId, { pinned }, rowAgentSlug(session));
        invalidateV2Sessions();
      } catch {
        rollback();
        toast.error(pinned ? 'Could not pin chat' : 'Could not unpin chat');
      }
    },
    onMoveToProject: async (session, projectId) => {
      try {
        await moveChatToProject(session.id, session.sessionId, projectId, rowAgentSlug(session));
      } catch {
        toast.error(projectId ? 'Could not move chat' : 'Could not remove chat from project');
      }
    },
  };
}

export function AISidebar({
  activeSessionId,
  onCreateChat,
  onSelectSession,
  onToggleCollapse,
}: AISidebarProps): ReactElement {
  const { isMobile } = usePlatform();
  const { workspaceId } = useParams<{ workspaceId?: string }>();
  const { pathname } = useLocation();
  const prefixWs = (path: string): string => (workspaceId ? `/${workspaceId}${path}` : path);

  const [recentsOpen, setRecentsOpen] = useState(true);
  const [pinnedOpen, setPinnedOpen] = useState(true);

  const routedActiveItem = NAV_ITEMS.find(item => pathname.includes(item.matchPath ?? item.to));

  const visibleNavItems = useVisibleAINavItems(pathname.includes('/ai/daily-brief'));
  const primaryNavItems = visibleNavItems.filter(item => !item.more);
  const moreNavItems = visibleNavItems.filter(item => item.more);
  const moreActive = moreNavItems.some(item => item.key === routedActiveItem?.key);
  const isNewChatActive = !routedActiveItem && !activeSessionId;

  // One history across every agent, newest first, 50 at a time; the filter
  // narrows it to one agent on the server, so it reaches unloaded chats too.
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  // Recents holds the unfiled chats; a filed one lives under its project
  // instead, so `'none'` keeps a chat from appearing in both places at once.
  const {
    conversations: sessions,
    agents,
    hasMore,
    isLoadingMore,
    loadMore,
  } = useV2SessionsList({ agentSlug: agentFilter, projectId: 'none' });
  // Pinned stays unfiltered. A pin is a shortcut to a chat wherever it lives,
  // so filing a pinned chat into a project must not drop it out of Pinned.
  const { conversations: allSessions } = useV2SessionsList({ agentSlug: agentFilter });
  const directory = useAgentDirectory();
  const pinnedSessions = allSessions.filter(session => session.isStarred);
  const { own: ownSessions } = splitAutoReplies(sessions.filter(session => !session.isStarred));
  const recentGroups = groupByRecency(ownSessions);
  const visibleCount = pinnedSessions.length + ownSessions.length;
  // Scopes the remembered expanded-projects set to whoever is signed in.
  const { user } = useAuth();
  const {
    projects,
    onSelect: handleSelectSession,
    onDelete: handleDeleteSession,
    onRename: handleRenameSession,
    onTogglePin: handleTogglePinSession,
    onMoveToProject: handleMoveToProject,
  } = useSessionRowActions({ activeSessionId, onSelectSession, onCreateChat });

  return (
    <div className={cn('flex h-full w-full flex-col', isMobile && 'bg-sidebar')}>
      <div className='h-[52px] w-full shrink-0'>
        <AppNavigator />
      </div>
      <div className='flex min-h-0 flex-1 flex-col gap-3 border-t border-sidebar-border-muted px-3 pb-12 pt-3 sm:pb-3'>
        <div className='flex shrink-0 items-center justify-between px-3 py-1'>
          <h2 className='text-base font-bold leading-7 tracking-[-0.32px] text-sidebar-accent-foreground'>
            Xyne AI
          </h2>
          {onToggleCollapse && (
            <button
              type='button'
              onClick={onToggleCollapse}
              aria-label='Collapse sidebar'
              aria-controls='ai-sidebar'
              title='Collapse sidebar'
              className='hidden size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground md:grid'
              data-track-category='XyneAI'
              data-track-name='TOGGLE_DESKTOP_SIDEBAR'
            >
              <SidebarLeftClose className='size-4' />
            </button>
          )}
        </div>

        <div className='flex min-h-0 flex-1 flex-col gap-4'>
          <nav className='flex shrink-0 flex-col gap-1'>
            <SidebarNavItem
              icon={ChatPlus as NavIcon}
              label='New Chat'
              active={isNewChatActive}
              onClick={onCreateChat}
            />
            {primaryNavItems.map(({ key, label, description, icon: Icon, to, trackName }) => {
              const isActive = routedActiveItem?.key === key;
              return (
                <Link
                  key={key}
                  to={prefixWs(to)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-description={description}
                  {...(trackName
                    ? { 'data-track-category': 'XyneAI', 'data-track-name': trackName }
                    : {})}
                  className={cn(
                    NAV_ITEM_CLASS,
                    isActive ? NAV_ITEM_ACTIVE_CLASS : NAV_ITEM_IDLE_CLASS,
                  )}
                >
                  <span className='flex size-4 shrink-0 items-center justify-center'>
                    <Icon className='size-4' aria-hidden />
                  </span>
                  <span className='block min-w-0 flex-1 truncate text-left'>{label}</span>
                </Link>
              );
            })}
            {moreNavItems.length > 0 && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <button
                    type='button'
                    className={cn(
                      NAV_ITEM_CLASS,
                      moreActive ? NAV_ITEM_ACTIVE_CLASS : NAV_ITEM_IDLE_CLASS,
                      'data-[state=open]:bg-sidebar-accent',
                    )}
                    data-track-category='XyneAI'
                    data-track-name='SIDEBAR_USAGE_SETTINGS'
                  >
                    <span className='flex size-4 shrink-0 items-center justify-center'>
                      <ThreeDotsMenuHorizontal className='size-4' aria-hidden />
                    </span>
                    <span className='block min-w-0 flex-1 truncate text-left'>
                      Usage & settings
                    </span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='start' className='w-64 rounded-xl p-1.5'>
                  {moreNavItems.map(item => {
                    const isActive = routedActiveItem?.key === item.key;
                    return (
                      <DropdownMenuItem
                        key={item.key}
                        asChild
                        className={cn(
                          'items-start gap-2.5 rounded-lg px-2.5 py-2',
                          isActive && 'bg-accent',
                        )}
                      >
                        <Link
                          to={prefixWs(item.to)}
                          aria-current={isActive ? 'page' : undefined}
                          data-track-category='XyneAI'
                          data-track-name='SIDEBAR_NAV'
                          data-track-metadata={JSON.stringify({ label: item.label })}
                        >
                          <item.icon className='mt-0.5 size-4 shrink-0' aria-hidden />
                          <span className='flex min-w-0 flex-col gap-0.5'>
                            <span className='text-sm leading-5 text-foreground'>{item.label}</span>
                            <span className='text-xs leading-4 text-muted-foreground'>
                              {item.description}
                            </span>
                          </span>
                        </Link>
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </nav>

          <div className='flex min-h-0 flex-1 flex-col'>
            {pinnedSessions.length > 0 && (
              <div className='flex max-h-[40%] shrink-0 flex-col'>
                <div className='flex h-7 shrink-0 items-center px-3'>
                  <button
                    type='button'
                    onClick={() => setPinnedOpen(prev => !prev)}
                    aria-expanded={pinnedOpen}
                    className='flex min-w-0 flex-1 items-center gap-1 text-xs font-medium capitalize tracking-[0.48px] text-sidebar-foreground transition-colors hover:text-sidebar-accent-foreground'
                    data-track-category='XyneAI'
                    data-track-name='TOGGLE_PINNED'
                  >
                    <span className='block truncate text-left'>Pinned</span>
                    <ChevronBigDown
                      size={12}
                      className={cn(
                        'shrink-0 transition-transform duration-200',
                        !pinnedOpen && '-rotate-90',
                      )}
                      aria-hidden
                    />
                  </button>
                </div>
                {pinnedOpen && (
                  <div className='min-h-0 overflow-y-auto no-scrollbar'>
                    <SessionHistory
                      sessions={pinnedSessions}
                      activeSessionId={activeSessionId}
                      onSelect={handleSelectSession}
                      onDelete={handleDeleteSession}
                      onRename={handleRenameSession}
                      onTogglePin={handleTogglePinSession}
                      projects={projects}
                      onMoveToProject={handleMoveToProject}
                      showEmpty={false}
                    />
                  </div>
                )}
              </div>
            )}

            <SidebarProjects
              agentFilter={agentFilter}
              userId={user?.id}
              onCreateChatInProject={projectId => onCreateChat(projectId)}
              renderSessions={projectSessions => (
                <SessionHistory
                  sessions={projectSessions}
                  activeSessionId={activeSessionId}
                  onSelect={handleSelectSession}
                  onDelete={handleDeleteSession}
                  onRename={handleRenameSession}
                  onTogglePin={handleTogglePinSession}
                  projects={projects}
                  onMoveToProject={handleMoveToProject}
                  showEmpty={false}
                />
              )}
            />

            <div className='group flex h-7 shrink-0 items-center justify-between gap-2 rounded-[10px] px-3'>
              <button
                type='button'
                onClick={() => setRecentsOpen(prev => !prev)}
                aria-expanded={recentsOpen}
                className='flex min-w-0 flex-1 items-center gap-1 text-xs font-medium capitalize tracking-[0.48px] text-sidebar-foreground transition-colors hover:text-sidebar-accent-foreground'
                data-track-category='XyneAI'
                data-track-name='TOGGLE_RECENTS'
              >
                <span className='block truncate text-left'>Recents</span>
                <ChevronBigDown
                  size={12}
                  className={cn(
                    'shrink-0 transition-transform duration-200',
                    !recentsOpen && '-rotate-90',
                  )}
                  aria-hidden
                />
              </button>
              <div className='flex shrink-0 items-center gap-0.5'>
                <button
                  type='button'
                  onClick={() => onCreateChat()}
                  aria-label='New chat'
                  title='New chat'
                  className='flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
                  data-track-category='XyneAI'
                  data-track-name='NEW_CHAT_FROM_RECENTS'
                >
                  <ChatPlus className='size-3.5' aria-hidden />
                </button>
                <ConversationAgentFilter
                  options={agents}
                  value={agentFilter}
                  onChange={setAgentFilter}
                />
              </div>
            </div>

            {recentsOpen && (
              <div className='min-h-0 flex-1 overflow-y-auto no-scrollbar'>
                {agentFilter && visibleCount === 0 ? (
                  <div className='px-3 pt-6 text-center' data-testid='agent-filter-empty'>
                    <p className='text-sm text-sidebar-accent-foreground'>
                      No chats with {agentIdentity(directory, agentFilter).name}
                    </p>
                    <button
                      type='button'
                      onClick={() => setAgentFilter(null)}
                      data-track-category='XyneAI'
                      data-track-name='CLEAR_AGENT_FILTER_EMPTY'
                      className='mt-1 text-xs font-medium text-sidebar-primary hover:underline'
                    >
                      Show all agents
                    </button>
                  </div>
                ) : recentGroups.length === 0 ? (
                  <SessionHistory
                    sessions={[]}
                    activeSessionId={activeSessionId}
                    onSelect={handleSelectSession}
                    onDelete={handleDeleteSession}
                    onRename={handleRenameSession}
                    onTogglePin={handleTogglePinSession}
                    projects={projects}
                    onMoveToProject={handleMoveToProject}
                    showEmpty={visibleCount === 0}
                  />
                ) : (
                  recentGroups.map(group => (
                    <section key={group.label} aria-label={group.label}>
                      <h3 className='px-3 pb-0.5 pt-3 text-[11px] font-medium text-muted-foreground first:pt-1'>
                        {group.label}
                      </h3>
                      <SessionHistory
                        sessions={group.conversations}
                        activeSessionId={activeSessionId}
                        onSelect={handleSelectSession}
                        onDelete={handleDeleteSession}
                        onRename={handleRenameSession}
                        onTogglePin={handleTogglePinSession}
                        projects={projects}
                        onMoveToProject={handleMoveToProject}
                        showEmpty={false}
                      />
                    </section>
                  ))
                )}
                <ConversationListEnd
                  hasMore={hasMore}
                  isLoadingMore={isLoadingMore}
                  onLoadMore={() => void loadMore()}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
