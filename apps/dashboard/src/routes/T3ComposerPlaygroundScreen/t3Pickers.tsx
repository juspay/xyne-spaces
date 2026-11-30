/* eslint-disable local-rules/require-tracking-on-click -- throwaway visual playground, not product UI */
import { ReactElement, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FolderGit,
  Folder,
  FolderPlus,
  GitBranch,
  Laptop,
  Lock,
  PenLine,
  Plus,
  Scale,
  Search,
  Server,
  ShieldCheck,
  ShieldOff,
  Star,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  DEFAULT_PERMISSION,
  MACHINES,
  PERMISSIONS,
  PROVIDERS,
  SAMPLE_REFS,
  type GitRef,
  type Machine,
  type PermissionId,
  type Project,
  type Provider,
  type ProviderId,
} from './t3Data';

// ---------------------------------------------------------------- popover

/** A trigger plus a glass popup anchored to it; closes on outside click and Escape. */
export function Popover({
  trigger,
  children,
  side = 'top',
  align = 'end',
  open,
  onOpenChange,
  className,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end' | 'center';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className?: string;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOpenChange(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onOpenChange]);

  return (
    <div ref={ref} className='t3c-pop-anchor'>
      {trigger({ open, toggle: () => onOpenChange(!open) })}
      {open && (
        <div className={`t3c-pop ${className ?? ''}`} data-side={side} data-align={align}>
          {children(() => onOpenChange(false))}
        </div>
      )}
    </div>
  );
}

function useOpen(): [boolean, (v: boolean) => void] {
  return useState(false);
}

// ---------------------------------------------------------------- icons

export function ProviderGlyph({
  provider,
  size = 16,
}: {
  provider: Provider;
  size?: number;
}): ReactElement {
  if (provider.id === 'claude') {
    return (
      <svg
        aria-hidden
        viewBox='0 0 16 16'
        width={size}
        height={size}
        style={{ color: provider.accent, flexShrink: 0 }}
      >
        {[0, 30, 60, 90, 120, 150].map(deg => (
          <rect
            key={deg}
            x='7.25'
            y='1.5'
            width='1.5'
            height='13'
            rx='0.75'
            fill='currentColor'
            transform={`rotate(${deg} 8 8)`}
          />
        ))}
      </svg>
    );
  }
  return (
    <span
      aria-hidden
      className='t3c-provider-dot'
      style={{ width: size, height: size, background: provider.accent, fontSize: size * 0.56 }}
    >
      {provider.name.charAt(0)}
    </span>
  );
}

/** T3's effort glyph: whole-pixel bars rising to the text baseline. */
export function EffortGlyph({ count, filled }: { count: number; filled: number }): ReactElement {
  const height = 14;
  const maxBar = height - 2;
  const width = 4 * count - 2;
  const step = Math.max(1, Math.round(maxBar / 2 / Math.max(count - 1, 1)));
  return (
    <svg
      aria-hidden
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ width, height }}
    >
      {Array.from({ length: count }, (_, i) => {
        const barHeight = maxBar - (count - 1 - i) * step;
        return (
          <rect
            key={i}
            x={i * 4}
            y={maxBar - barHeight}
            width={2}
            height={barHeight}
            fill='currentColor'
            opacity={i < filled ? 1 : 0.4}
          />
        );
      })}
    </svg>
  );
}

export const PERMISSION_ICONS: Record<PermissionId, LucideIcon> = {
  supervised: Lock,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- ids mirror T3's runtime modes
  'auto-edits': PenLine,
  auto: ShieldCheck,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- ids mirror T3's runtime modes
  'full-access': ShieldOff,
};

// ---------------------------------------------------------------- model picker

export interface ModelSelection {
  providerId: ProviderId;
  modelId: string;
  effort: Record<ProviderId, string>;
  fast: boolean;
}

export function effortSuffix(provider: Provider, effortId: string, fast: boolean): ReactNode {
  const ordinary = provider.effort.filter(e => !e.named);
  const level = provider.effort.find(e => e.id === effortId);
  const parts: ReactNode[] = [];
  if (level?.named) parts.push(<span key='w'>{level.label}</span>);
  else if (level && ordinary.length >= 2) {
    parts.push(
      <EffortGlyph
        key='g'
        count={ordinary.length}
        filled={ordinary.findIndex(e => e.id === effortId) + 1}
      />,
    );
  }
  if (fast) parts.push(<Zap key='f' style={{ width: 12, height: 12 }} />);
  return parts.length ? <span className='t3c-suffix'>{parts}</span> : null;
}

export function ModelPicker({
  value,
  onChange,
  permission,
  onPermissionChange,
  favorites,
  onToggleFavorite,
  open,
  onOpenChange,
}: {
  value: ModelSelection;
  onChange: (next: ModelSelection) => void;
  permission: PermissionId;
  onPermissionChange: (p: PermissionId) => void;
  favorites: string[];
  onToggleFavorite: (modelId: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const provider = PROVIDERS.find(p => p.id === value.providerId) ?? PROVIDERS[0]!;
  const model = provider.models.find(m => m.id === value.modelId) ?? provider.models[0]!;

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      side='top'
      align='end'
      className='t3c-pop-model'
      trigger={({ open: isOpen, toggle }) => (
        <button
          type='button'
          className='t3c-control'
          data-open={isOpen}
          onClick={toggle}
          title={`${model.name} (⌘⇧M)`}
          aria-haspopup='dialog'
          aria-expanded={isOpen}
        >
          <ProviderGlyph provider={provider} />
          <span>{model.name}</span>
          {effortSuffix(provider, value.effort[provider.id], value.fast && provider.hasFast)}
        </button>
      )}
    >
      {close => (
        <ModelPickerBody
          value={value}
          onChange={onChange}
          permission={permission}
          onPermissionChange={onPermissionChange}
          favorites={favorites}
          onToggleFavorite={onToggleFavorite}
          close={close}
        />
      )}
    </Popover>
  );
}

function ModelPickerBody({
  value,
  onChange,
  permission,
  onPermissionChange,
  favorites,
  onToggleFavorite,
  close,
}: {
  value: ModelSelection;
  onChange: (next: ModelSelection) => void;
  permission: PermissionId;
  onPermissionChange: (p: PermissionId) => void;
  favorites: string[];
  onToggleFavorite: (modelId: string) => void;
  close: () => void;
}): ReactElement {
  const [tab, setTab] = useState<ProviderId | 'favorites'>(value.providerId);
  const [query, setQuery] = useState('');
  const [showOlder, setShowOlder] = useState(false);
  const [permOpen, setPermOpen] = useOpen();
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => searchRef.current?.focus(), []);

  const activeProvider = PROVIDERS.find(p => p.id === value.providerId) ?? PROVIDERS[0]!;
  const tabProvider = tab === 'favorites' ? null : (PROVIDERS.find(p => p.id === tab) ?? null);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = PROVIDERS.flatMap(p => p.models.map(m => ({ provider: p, model: m })));
    if (q)
      return all.filter(
        r => r.model.name.toLowerCase().includes(q) || r.provider.name.toLowerCase().includes(q),
      );
    if (tab === 'favorites') return all.filter(r => favorites.includes(r.model.id));
    return all.filter(r => r.provider.id === tab && (showOlder || !r.model.older));
  }, [query, tab, favorites, showOlder]);
  const olderCount = tabProvider?.models.filter(m => m.older).length ?? 0;

  const effortLevels = activeProvider.effort;
  const currentEffort = value.effort[activeProvider.id];
  const currentPerm = PERMISSIONS.find(p => p.id === permission)!;
  const PermIcon: LucideIcon = PERMISSION_ICONS[permission];

  return (
    <div className='t3c-mp'>
      <div className='t3c-mp-main'>
        <div className='t3c-mp-sidebar' role='toolbar' aria-label='Providers'>
          <button
            type='button'
            className='t3c-mp-side-btn'
            aria-pressed={tab === 'favorites'}
            title='Favorites'
            aria-label='Favorites'
            onClick={() => setTab('favorites')}
          >
            <Star style={{ width: 18, height: 18, fill: 'currentColor' }} />
          </button>
          <div className='t3c-mp-side-sep' />
          {PROVIDERS.map(p => (
            <button
              key={p.id}
              type='button'
              className='t3c-mp-side-btn'
              aria-pressed={tab === p.id}
              data-disabled={p.needsSetup}
              title={p.needsSetup ? `${p.name} · not set up` : p.name}
              onClick={() => setTab(p.id)}
            >
              <ProviderGlyph provider={p} size={20} />
            </button>
          ))}
        </div>

        <div className='t3c-mp-list'>
          <div className='t3c-mp-search'>
            <Search />
            <input
              ref={searchRef}
              value={query}
              placeholder='Search models...'
              onChange={e => setQuery(e.target.value)}
              aria-label='Search models'
            />
          </div>
          <div className='t3c-mp-rows'>
            {tabProvider?.needsSetup && !query ? (
              <div className='t3c-mp-setup'>
                <p>{tabProvider.name} isn&apos;t set up on this machine yet.</p>
                <button type='button' className='t3c-btn-outline'>
                  Set up {tabProvider.name}
                </button>
              </div>
            ) : rows.length === 0 ? (
              <div className='t3c-mp-empty'>
                {tab === 'favorites' && !query ? 'No favorites yet' : 'No models found'}
              </div>
            ) : (
              rows.map(({ provider, model }) => {
                const selected = provider.id === value.providerId && model.id === value.modelId;
                const fav = favorites.includes(model.id);
                return (
                  <div
                    key={model.id}
                    className='t3c-mp-row'
                    data-selected={selected}
                    data-disabled={provider.needsSetup}
                  >
                    <button
                      type='button'
                      className='t3c-mp-row-main'
                      disabled={provider.needsSetup}
                      onClick={() => {
                        onChange({ ...value, providerId: provider.id, modelId: model.id });
                        close();
                      }}
                    >
                      {(query || tab === 'favorites') && (
                        <ProviderGlyph provider={provider} size={14} />
                      )}
                      <span className='t3c-mp-row-name'>{model.name}</span>
                      {model.badge && <span className='t3c-badge'>{model.badge}</span>}
                      {selected && <Check className='t3c-mp-check' />}
                    </button>
                    <button
                      type='button'
                      className='t3c-mp-fav'
                      data-on={fav}
                      aria-label={fav ? 'Remove from favorites' : 'Add to favorites'}
                      onClick={() => onToggleFavorite(model.id)}
                    >
                      <Star />
                    </button>
                  </div>
                );
              })
            )}
            {!query && tab !== 'favorites' && olderCount > 0 && !tabProvider?.needsSetup && (
              <button type='button' className='t3c-mp-more' onClick={() => setShowOlder(v => !v)}>
                {showOlder ? 'Show less' : 'Show more'}
              </button>
            )}
          </div>
        </div>

        <div className='t3c-mp-effort'>
          <div className='t3c-mp-effort-head'>
            <span>Effort</span>
            <span className='t3c-mp-effort-model'>
              {activeProvider.models.find(m => m.id === value.modelId)?.name}
            </span>
          </div>
          <div className='t3c-mp-effort-rows' role='radiogroup' aria-label='Effort'>
            {effortLevels.length === 0 ? (
              <div className='t3c-mp-empty' style={{ padding: '6px 8px' }}>
                This model has no effort levels.
              </div>
            ) : (
              effortLevels.map(level => (
                <button
                  key={level.id}
                  type='button'
                  role='radio'
                  aria-checked={currentEffort === level.id}
                  className='t3c-col-row'
                  onClick={() =>
                    onChange({
                      ...value,
                      effort: { ...value.effort, [activeProvider.id]: level.id },
                    })
                  }
                >
                  <span style={{ flex: 1 }}>{level.label}</span>
                  {level.id === activeProvider.defaultEffort && (
                    <span className='t3c-default-tag'>Default</span>
                  )}
                  {currentEffort === level.id && <Check style={{ width: 14, height: 14 }} />}
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      <div className='t3c-mp-footer'>
        {activeProvider.hasFast ? (
          <div className='t3c-seg' role='radiogroup' aria-label='Speed'>
            {(['standard', 'fast'] as const).map(s => (
              <button
                key={s}
                type='button'
                role='radio'
                aria-checked={(s === 'fast') === value.fast}
                className='t3c-seg-btn'
                onClick={() => onChange({ ...value, fast: s === 'fast' })}
              >
                {s === 'fast' && <Zap style={{ width: 12, height: 12 }} />}
                {s === 'fast' ? 'Fast' : 'Standard'}
              </button>
            ))}
          </div>
        ) : (
          <span className='t3c-muted-xs'>No speed options</span>
        )}
        <Popover
          open={permOpen}
          onOpenChange={setPermOpen}
          side='top'
          align='end'
          className='t3c-pop-menu'
          trigger={({ toggle }) => (
            <button
              type='button'
              className='t3c-perm-btn'
              onClick={toggle}
              aria-label={`Permissions: ${currentPerm.label}`}
            >
              <PermIcon style={{ width: 14, height: 14 }} />
              {currentPerm.label}
              <ChevronUp style={{ width: 12, height: 12 }} />
            </button>
          )}
        >
          {closePerm => (
            <PermissionMenu
              value={permission}
              onChange={p => {
                onPermissionChange(p);
                closePerm();
              }}
            />
          )}
        </Popover>
      </div>
    </div>
  );
}

export function PermissionMenu({
  value,
  onChange,
}: {
  value: PermissionId;
  onChange: (p: PermissionId) => void;
}): ReactElement {
  return (
    <div className='t3c-menu' role='menu' style={{ width: 288 }}>
      <div className='t3c-menu-label'>Permissions</div>
      {PERMISSIONS.map(p => {
        const Icon: LucideIcon = PERMISSION_ICONS[p.id];
        return (
          <button
            key={p.id}
            type='button'
            role='menuitemradio'
            aria-checked={value === p.id}
            className='t3c-menu-item t3c-menu-item-2l'
            onClick={() => onChange(p.id)}
          >
            <Icon />
            <span className='t3c-menu-text'>
              <span>
                {p.label}
                {p.id === DEFAULT_PERMISSION && <span className='t3c-default-tag'> Default</span>}
              </span>
              <span className='t3c-menu-desc'>{p.description}</span>
            </span>
            {value === p.id && <Check className='t3c-menu-check' />}
          </button>
        );
      })}
    </div>
  );
}

/** Footer chip T3 shows only when the mode differs from the user's default. */
export function PermissionChip({
  value,
  onChange,
}: {
  value: PermissionId;
  onChange: (p: PermissionId) => void;
}): ReactElement | null {
  const [open, setOpen] = useOpen();
  if (value === DEFAULT_PERMISSION) return null;
  const Icon: LucideIcon = PERMISSION_ICONS[value];
  const label = PERMISSIONS.find(p => p.id === value)?.label;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side='top'
      align='end'
      className='t3c-pop-menu'
      trigger={({ open: isOpen, toggle }) => (
        <button
          type='button'
          className='t3c-control'
          data-open={isOpen}
          data-emphasized
          onClick={toggle}
          title='Permissions (⌘⇧A)'
        >
          <Icon style={{ width: 16, height: 16 }} className='t3c-muted-icon' />
          <span>{label}</span>
        </button>
      )}
    >
      {close => (
        <PermissionMenu
          value={value}
          onChange={p => {
            onChange(p);
            close();
          }}
        />
      )}
    </Popover>
  );
}

// ---------------------------------------------------------------- project picker (hero)

export function ProjectPicker({
  projects,
  value,
  onSelect,
  onAddProject,
  label,
}: {
  projects: Project[];
  value: Project | null;
  onSelect: (p: Project) => void;
  onAddProject: () => void;
  label: string;
}): ReactElement {
  const [open, setOpen] = useOpen();
  const [query, setQuery] = useState('');
  const filtered = projects.filter(p => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Popover
      open={open}
      onOpenChange={o => {
        setOpen(o);
        if (!o) setQuery('');
      }}
      side='bottom'
      align='center'
      className='t3c-pop-menu'
      trigger={({ open: isOpen, toggle }) => (
        <button type='button' className='t3c-project-trigger' data-open={isOpen} onClick={toggle}>
          {label}
        </button>
      )}
    >
      {close => (
        <div className='t3c-menu' style={{ width: 288 }}>
          <div className='t3c-menu-search'>
            <Search />
            {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
            <input
              autoFocus
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder='Search projects...'
              aria-label='Search projects'
            />
          </div>
          <button
            type='button'
            className='t3c-menu-item'
            onClick={() => {
              close();
              onAddProject();
            }}
          >
            <FolderPlus />
            <span className='t3c-menu-text'>Add project</span>
          </button>
          {filtered.length > 0 && <div className='t3c-menu-sep' />}
          {filtered.map(p => (
            <button
              key={p.path}
              type='button'
              className='t3c-menu-item t3c-menu-item-2l'
              onClick={() => {
                onSelect(p);
                close();
              }}
            >
              <Folder />
              <span className='t3c-menu-text'>
                <span>{p.name}</span>
                <span className='t3c-menu-desc'>{p.path}</span>
              </span>
              {value?.path === p.path && <Check className='t3c-menu-check' />}
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

// ---------------------------------------------------------------- context strip pickers

export function MachinePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}): ReactElement {
  const [open, setOpen] = useOpen();
  const current: Machine | undefined = MACHINES.find(m => m.id === value);
  const label =
    value === 'auto' ? 'Auto balance' : value === 'local' ? 'Local' : (current?.name ?? 'Local');
  const Icon: LucideIcon = value === 'auto' ? Scale : current?.kind === 'server' ? Server : Laptop;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side='bottom'
      align='start'
      className='t3c-pop-menu'
      trigger={({ open: isOpen, toggle }) => (
        <button
          type='button'
          className='t3c-strip-btn'
          data-open={isOpen}
          onClick={toggle}
          title='Run on (⌘⇧H)'
        >
          <Icon />
          {label}
        </button>
      )}
    >
      {close => (
        <div className='t3c-menu' style={{ width: 240 }}>
          <div className='t3c-menu-label'>Run on</div>
          <button
            type='button'
            className='t3c-menu-item'
            onClick={() => {
              onChange('auto');
              close();
            }}
          >
            <Scale />
            <span className='t3c-menu-text'>Auto balance</span>
            {value === 'auto' && <Check className='t3c-menu-check' />}
          </button>
          {MACHINES.map(m => {
            const MIcon: LucideIcon = m.kind === 'server' ? Server : Laptop;
            return (
              <button
                key={m.id}
                type='button'
                className='t3c-menu-item'
                disabled={!m.online}
                onClick={() => {
                  onChange(m.id);
                  close();
                }}
              >
                <MIcon />
                <span className='t3c-menu-text'>
                  {m.name}
                  {!m.online && <span className='t3c-default-tag'> Offline</span>}
                </span>
                <span className='t3c-status-dot' data-online={m.online} />
                {value === m.id && <Check className='t3c-menu-check' />}
              </button>
            );
          })}
          <div className='t3c-menu-sep' />
          <button type='button' className='t3c-menu-item' onClick={close}>
            <Plus />
            <span className='t3c-menu-text'>Add to another machine</span>
          </button>
        </div>
      )}
    </Popover>
  );
}

export type WorkspaceMode = 'checkout' | 'worktree' | 'previous';

export function WorkspaceModePicker({
  value,
  onChange,
  previousWorktree,
  projectPath,
}: {
  value: WorkspaceMode;
  onChange: (m: WorkspaceMode) => void;
  previousWorktree: string | null;
  projectPath: string | null;
}): ReactElement {
  const [open, setOpen] = useOpen();
  const label =
    value === 'worktree'
      ? 'New worktree'
      : value === 'previous'
        ? (previousWorktree ?? 'Previous worktree')
        : 'Current checkout';
  const Icon: LucideIcon = value === 'checkout' ? Folder : FolderGit;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side='bottom'
      align='start'
      className='t3c-pop-menu'
      trigger={({ open: isOpen, toggle }) => (
        <button
          type='button'
          className='t3c-strip-btn'
          data-open={isOpen}
          onClick={toggle}
          title='Workspace (⌘⇧X)'
        >
          <Icon />
          {label}
        </button>
      )}
    >
      {close => (
        <div className='t3c-menu' style={{ width: 280 }}>
          <div className='t3c-menu-label'>Workspace</div>
          <button
            type='button'
            className='t3c-menu-item t3c-menu-item-2l'
            onClick={() => {
              onChange('checkout');
              close();
            }}
          >
            <Folder />
            <span className='t3c-menu-text'>
              <span>Current checkout</span>
              <span className='t3c-menu-desc'>
                Work directly in {projectPath ?? 'the project folder'}
              </span>
            </span>
            {value === 'checkout' && <Check className='t3c-menu-check' />}
          </button>
          <button
            type='button'
            className='t3c-menu-item t3c-menu-item-2l'
            onClick={() => {
              onChange('worktree');
              close();
            }}
          >
            <FolderGit />
            <span className='t3c-menu-text'>
              <span>New worktree</span>
              <span className='t3c-menu-desc'>Isolated copy on its own branch</span>
            </span>
            {value === 'worktree' && <Check className='t3c-menu-check' />}
          </button>
          {previousWorktree && (
            <button
              type='button'
              className='t3c-menu-item t3c-menu-item-2l'
              onClick={() => {
                onChange('previous');
                close();
              }}
            >
              <FolderGit />
              <span className='t3c-menu-text'>
                <span>Previous worktree</span>
                <span className='t3c-menu-desc'>{previousWorktree}</span>
              </span>
              <span className='t3c-kbd'>⌘⇧L</span>
              {value === 'previous' && <Check className='t3c-menu-check' />}
            </button>
          )}
          <div className='t3c-menu-sep' />
          <button
            type='button'
            className='t3c-menu-item'
            onClick={() => {
              void navigator.clipboard?.writeText(projectPath ?? '');
              close();
            }}
          >
            <Copy />
            <span className='t3c-menu-text'>Copy full path</span>
          </button>
        </div>
      )}
    </Popover>
  );
}

export function BranchPicker({
  value,
  onChange,
  startFromRemote,
  onStartFromRemoteChange,
  showRemoteToggle,
}: {
  value: string;
  onChange: (branch: string) => void;
  startFromRemote: boolean;
  onStartFromRemoteChange: (v: boolean) => void;
  showRemoteToggle: boolean;
}): ReactElement {
  const [open, setOpen] = useOpen();
  const [query, setQuery] = useState('');
  const [refs, setRefs] = useState<GitRef[]>(SAMPLE_REFS);
  const q = query.trim();
  const filtered = refs.filter(r => r.name.toLowerCase().includes(q.toLowerCase()));
  const exact = refs.some(r => r.name === q);
  return (
    <Popover
      open={open}
      onOpenChange={o => {
        setOpen(o);
        if (!o) setQuery('');
      }}
      side='bottom'
      align='end'
      className='t3c-pop-menu'
      trigger={({ open: isOpen, toggle }) => (
        <button
          type='button'
          className='t3c-strip-btn'
          data-open={isOpen}
          onClick={toggle}
          title={`Branch: ${value} (⌘⇧G)`}
        >
          <GitBranch />
          {value}
          <ChevronDown style={{ width: 12, height: 12, opacity: 0.7 }} />
        </button>
      )}
    >
      {close => (
        <div className='t3c-menu' style={{ width: 300 }}>
          <div className='t3c-menu-search'>
            <Search />
            {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
            <input
              autoFocus
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder='Search refs...'
              aria-label='Search refs'
            />
          </div>
          <div className='t3c-menu-scroll'>
            {q && !exact && (
              <button
                type='button'
                className='t3c-menu-item'
                onClick={() => {
                  setRefs(prev => [{ name: q, tags: [] }, ...prev]);
                  onChange(q);
                  close();
                }}
              >
                <Plus />
                <span className='t3c-menu-text'>
                  Create and switch to <strong>{q}</strong>
                </span>
              </button>
            )}
            {filtered.map(r => (
              <button
                key={r.name}
                type='button'
                className='t3c-menu-item'
                onClick={() => {
                  onChange(r.name);
                  close();
                }}
              >
                <GitBranch />
                <span className='t3c-menu-text t3c-mono'>{r.name}</span>
                {r.tags.map(t => (
                  <span key={t} className='t3c-badge' data-tone={t}>
                    {t}
                  </span>
                ))}
                {value === r.name && <Check className='t3c-menu-check' />}
              </button>
            ))}
            {filtered.length === 0 && !q && <div className='t3c-mp-empty'>No refs</div>}
          </div>
          {showRemoteToggle && (
            <>
              <div className='t3c-menu-sep' />
              <label className='t3c-menu-item t3c-switch-row'>
                <span className='t3c-menu-text'>Start worktree from remote</span>
                <input
                  type='checkbox'
                  className='t3c-switch'
                  checked={startFromRemote}
                  onChange={e => onStartFromRemoteChange(e.target.checked)}
                />
              </label>
            </>
          )}
          <div className='t3c-menu-sep' />
          <button
            type='button'
            className='t3c-menu-item'
            onClick={() => {
              void navigator.clipboard?.writeText(value);
              close();
            }}
          >
            <Copy />
            <span className='t3c-menu-text'>Copy branch name</span>
          </button>
        </div>
      )}
    </Popover>
  );
}
