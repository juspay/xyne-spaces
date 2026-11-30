/* eslint-disable local-rules/require-tracking-on-click -- throwaway visual playground, not product UI */
import { ReactElement, useCallback, useEffect, useRef, useState } from 'react';
import { File, Mic, Paperclip, X } from 'lucide-react';
import './t3Composer.css';
import {
  DEFAULT_PERMISSION,
  PROVIDERS,
  SAMPLE_PROJECTS,
  type PermissionId,
  type Project,
  type ProviderId,
} from './t3Data';
import {
  BranchPicker,
  MachinePicker,
  ModelPicker,
  PermissionChip,
  ProjectPicker,
  WorkspaceModePicker,
  type ModelSelection,
  type WorkspaceMode,
} from './t3Pickers';
import { OurComposerStage } from './OurComposerStage';

// Throwaway, visual-only copy of T3 Code's composer (MIT, (c) 2026 T3 Tools Inc.) for
// comparing against ours. Pickers change local state only; nothing is sent anywhere.

type Layout = 'hero' | 'thread';
type Theme = 'light' | 'dark';

/** Follows the app: Midnight is the dark theme; Classic and Summer are light. */
function useAppTheme(): Theme {
  const read = (): Theme =>
    document.documentElement.getAttribute('data-theme') === 'midnight' ? 'dark' : 'light';
  const [theme, setTheme] = useState<Theme>(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return (): void => observer.disconnect();
  }, []);
  return theme;
}

const PLACEHOLDER = 'Ask anything. @ files, $ skills, / commands';

interface Attachment {
  id: string;
  file: File;
  url: string | null;
}

const INITIAL_EFFORT = Object.fromEntries(PROVIDERS.map(p => [p.id, p.defaultEffort])) as Record<
  ProviderId,
  string
>;

function SendGlyph(): ReactElement {
  return (
    <svg width='14' height='14' viewBox='0 0 14 14' fill='none' aria-hidden>
      <path
        d='M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5'
        stroke='currentColor'
        strokeWidth='1.8'
        strokeLinecap='round'
        strokeLinejoin='round'
      />
    </svg>
  );
}

function StopGlyph(): ReactElement {
  return (
    <svg width='12' height='12' viewBox='0 0 12 12' aria-hidden>
      <rect x='1.5' y='1.5' width='9' height='9' rx='1.5' fill='currentColor' />
    </svg>
  );
}

/** Desktop: the Electron folder dialog. Browser: a directory input, which only reveals the folder name. */
function useFolderPicker(onPicked: (p: Project) => void): {
  pick: () => void;
  input: ReactElement;
} {
  const inputRef = useRef<HTMLInputElement>(null);
  const pick = useCallback(() => {
    const pickFolder = window.electronAPI?.localHarness?.pickFolder;
    if (typeof pickFolder === 'function') {
      void pickFolder().then(folder => {
        if (folder?.path) {
          onPicked({
            name: folder.name,
            path: folder.path,
            ...(folder.branch ? { branch: folder.branch } : {}),
          });
        }
      });
      return;
    }
    inputRef.current?.click();
  }, [onPicked]);
  const input = (
    <input
      ref={inputRef}
      type='file'
      hidden
      // Non-standard attributes React passes through; they turn the picker into a folder picker.
      {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
      onChange={e => {
        const first = e.target.files?.[0];
        const rel =
          (first as (File & { webkitRelativePath?: string }) | undefined)?.webkitRelativePath ?? '';
        const name = rel.split('/')[0];
        if (name) onPicked({ name, path: `…/${name}` });
        e.target.value = '';
      }}
    />
  );
  return { pick, input };
}

function Composer({
  showStrip,
  project,
  needsProject,
}: {
  showStrip: boolean;
  project: Project | null;
  needsProject: boolean;
}): ReactElement {
  const [text, setText] = useState('');
  const [running, setRunning] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [model, setModel] = useState<ModelSelection>({
    providerId: 'claude',
    modelId: 'claude-opus-4-7',
    effort: INITIAL_EFFORT,
    fast: false,
  });
  const [favorites, setFavorites] = useState<string[]>(['claude-opus-4-7', 'gpt-5.5-codex']);
  const [permission, setPermission] = useState<PermissionId>(DEFAULT_PERMISSION);
  const [modelOpen, setModelOpen] = useState(false);
  const [machine, setMachine] = useState('local');
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('checkout');
  const [branch, setBranch] = useState(project?.branch ?? 'main');
  const [startFromRemote, setStartFromRemote] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => setBranch(project?.branch ?? 'main'), [project]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        setModelOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const addFiles = (files: FileList | File[]): void => {
    const next = Array.from(files).map(file => ({
      id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      url: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
    }));
    setAttachments(prev => [...prev, ...next]);
  };
  const removeAttachment = (id: string): void =>
    setAttachments(prev => {
      const hit = prev.find(a => a.id === id);
      if (hit?.url) URL.revokeObjectURL(hit.url);
      return prev.filter(a => a.id !== id);
    });

  const hasContent = text.trim().length > 0 || attachments.length > 0;
  const send = (): void => {
    if (running) {
      setRunning(false);
      return;
    }
    if (!hasContent) return;
    if (editorRef.current) editorRef.current.textContent = '';
    setText('');
    attachments.forEach(a => a.url && URL.revokeObjectURL(a.url));
    setAttachments([]);
    setRunning(true);
  };

  const images = attachments.filter(a => a.url);
  const files = attachments.filter(a => !a.url);

  return (
    <div className='t3c-shell'>
      <div className='t3c-main'>
        <div
          className='t3c-surface'
          data-drag={dragging}
          onDragOver={e => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={e => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
          }}
        >
          <div className='t3c-body'>
            {images.length > 0 && (
              <div className='t3c-media-row'>
                {images.map(a => (
                  <div key={a.id} className='t3c-thumb'>
                    <img src={a.url ?? ''} alt={a.file.name} />
                    <button
                      type='button'
                      className='t3c-thumb-x'
                      aria-label={`Remove ${a.file.name}`}
                      onClick={() => removeAttachment(a.id)}
                    >
                      <X />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {files.length > 0 && (
              <div className='t3c-file-list'>
                {files.map(a => (
                  <span key={a.id} className='t3c-file-chip'>
                    <File />
                    <span className='t3c-file-name'>{a.file.name}</span>
                    <button
                      type='button'
                      aria-label={`Remove ${a.file.name}`}
                      onClick={() => removeAttachment(a.id)}
                    >
                      <X />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className='t3c-editor-wrap'>
              <div
                ref={editorRef}
                className='t3c-editor'
                contentEditable
                suppressContentEditableWarning
                role='textbox'
                tabIndex={0}
                aria-multiline
                aria-label='Message'
                onInput={e => setText(e.currentTarget.textContent ?? '')}
                onPaste={e => {
                  if (e.clipboardData.files.length) {
                    e.preventDefault();
                    addFiles(e.clipboardData.files);
                  }
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              {text.length === 0 && (
                <div className='t3c-placeholder'>
                  {needsProject ? 'Choose a project above to start a thread' : PLACEHOLDER}
                </div>
              )}
            </div>
          </div>

          <div className='t3c-footer'>
            <div style={{ marginInlineEnd: 8 }}>
              <button
                type='button'
                className='t3c-icon-btn'
                aria-label='Attach files'
                title='Attach files'
                onClick={() => fileRef.current?.click()}
              >
                <Paperclip style={{ transform: 'translateY(1px)' }} />
              </button>
              <input
                ref={fileRef}
                type='file'
                multiple
                hidden
                onChange={e => {
                  if (e.target.files) addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>
            <div className='t3c-footer-right'>
              <div className='t3c-controls'>
                <ModelPicker
                  value={model}
                  onChange={setModel}
                  permission={permission}
                  onPermissionChange={setPermission}
                  favorites={favorites}
                  onToggleFavorite={id =>
                    setFavorites(prev =>
                      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id],
                    )
                  }
                  open={modelOpen}
                  onOpenChange={setModelOpen}
                />
                <PermissionChip value={permission} onChange={setPermission} />
              </div>
              <button
                type='button'
                className='t3c-icon-btn'
                aria-label='Voice input'
                title='Voice input (⌘⇧D)'
              >
                <Mic />
              </button>
              <button
                type='button'
                className='t3c-send'
                data-running={running}
                disabled={!running && !hasContent}
                aria-label={running ? 'Stop generation' : 'Send message'}
                onClick={send}
              >
                {running ? <StopGlyph /> : <SendGlyph />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {showStrip && (
        <div className='t3c-strip'>
          <div className='t3c-strip-group'>
            <MachinePicker value={machine} onChange={setMachine} />
            <span className='t3c-strip-sep' />
            <WorkspaceModePicker
              value={workspaceMode}
              onChange={setWorkspaceMode}
              previousWorktree='feat/t3-composer'
              projectPath={project?.path ?? null}
            />
          </div>
          {project && (
            <BranchPicker
              value={branch}
              onChange={setBranch}
              startFromRemote={startFromRemote}
              onStartFromRemoteChange={setStartFromRemote}
              showRemoteToggle={workspaceMode === 'worktree'}
            />
          )}
        </div>
      )}
    </div>
  );
}

const T3ComposerPlaygroundScreen = (): ReactElement => {
  const [which, setWhich] = useState<'t3' | 'ours'>('ours');
  return (
    <div style={{ position: 'relative', height: '100%' }}>
      <div className='absolute left-3 top-3 z-[60] flex gap-1 rounded-full border border-border bg-background p-0.5 text-xs'>
        {(['t3', 'ours'] as const).map(w => (
          <button
            key={w}
            type='button'
            aria-pressed={which === w}
            onClick={() => setWhich(w)}
            className={
              which === w
                ? 'rounded-full bg-secondary px-3 py-1 text-foreground'
                : 'rounded-full px-3 py-1 text-muted-foreground hover:text-foreground'
            }
          >
            {w === 't3' ? 'T3 Code' : 'Ours'}
          </button>
        ))}
      </div>
      {which === 't3' ? <T3Stage /> : <OurComposerStage />}
    </div>
  );
};

const T3Stage = (): ReactElement => {
  const [layout, setLayout] = useState<Layout>('hero');
  const theme = useAppTheme();
  const [projects, setProjects] = useState<Project[]>(SAMPLE_PROJECTS);
  const [project, setProject] = useState<Project | null>(SAMPLE_PROJECTS[0] ?? null);
  const [scratch, setScratch] = useState(false);

  const onPicked = useCallback((p: Project) => {
    setProjects(prev => (prev.some(x => x.path === p.path) ? prev : [p, ...prev]));
    setProject(p);
    setScratch(false);
  }, []);
  const folder = useFolderPicker(onPicked);

  const picker = (
    <ProjectPicker
      projects={projects}
      value={scratch ? null : project}
      onSelect={p => {
        setProject(p);
        setScratch(false);
      }}
      onAddProject={folder.pick}
      label={scratch ? 'No project' : (project?.name ?? 'Choose a project')}
    />
  );

  return (
    <div
      className='t3c-root'
      data-theme={theme}
      style={{ position: 'relative', height: '100%', overflow: 'auto' }}
    >
      {folder.input}
      <div className='t3c-toolbar'>
        <button type='button' aria-pressed={layout === 'hero'} onClick={() => setLayout('hero')}>
          New thread
        </button>
        <button
          type='button'
          aria-pressed={layout === 'thread'}
          onClick={() => setLayout('thread')}
        >
          In thread
        </button>
      </div>

      <div className='t3c-stage' data-layout={layout}>
        {layout === 'thread' && (
          <div style={{ flex: 1, paddingTop: 72 }}>
            <div className='t3c-thread-msg' data-role='user'>
              Add a folder picker to the AI composer
            </div>
            <div className='t3c-thread-msg'>
              The desktop bridge already exposes pickFolder(); the composer only needs a menu item
              that adds the result to localFolders.
            </div>
          </div>
        )}
        <div className='t3c-column'>
          {layout === 'hero' && (
            <div className='t3c-hero'>
              {scratch ? (
                <h1>What should we work on?</h1>
              ) : project ? (
                <h1>
                  <span>What should we build in</span>
                  <span>{picker}?</span>
                </h1>
              ) : (
                <h1>
                  <span>{picker}</span>
                  <span>to start</span>
                </h1>
              )}
              <p className='t3c-hero-sub'>
                {scratch ? (
                  picker
                ) : (
                  <button type='button' className='t3c-link' onClick={() => setScratch(true)}>
                    or start without a project
                  </button>
                )}
              </p>
            </div>
          )}
          <Composer
            showStrip={layout === 'hero' && !scratch}
            project={scratch ? null : project}
            needsProject={!scratch && !project}
          />
        </div>
      </div>
    </div>
  );
};

export default T3ComposerPlaygroundScreen;
