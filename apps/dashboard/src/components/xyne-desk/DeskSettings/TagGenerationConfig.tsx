import { logger, Event as LogEvent } from '../../../utils/logger';
import React, { useEffect, useRef, useState } from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../ui/Select/Select';
import { TAG_FORMAT_REGEX, TAG_FORMAT_MESSAGE, findDuplicateTags } from '@xyne/shared';
import { TagChipInput } from '../../ui/TagChipInput/TagChipInput';
import { useCategoryCatalog } from '../../../hooks/useCategoryCatalog';
import { tagsApi } from '../../../api/tagsApi';
import { tagsConfigApi } from '../../../api/tagsConfigApi';
import type {
  CategoryCatalogEntry,
  TagCategories,
  TagCategoryConfig,
  GeneratedTagPreviewItem,
} from '../../../api/tagsConfigApi';
import { TestClassificationForm } from './TestClassificationForm';
import {
  ConfigBackButton,
  ConfigErrorBanner,
  ConfigFormCard,
  ConfigListCard,
  ConfigRowActions,
  ConfigSectionHeading,
} from './ConfigPanelParts';
import { TagChip, CategoryLabel } from '../../tags/TagsBadge';

// ─── Constants ────────────────────────────────────────────────────────────────

const TAG_METHODS: { value: TagCategoryConfig['method']; label: string }[] = [
  { value: 'llm', label: 'LLM' },
  { value: 'manual', label: 'Manual' },
];

// ─── Form state ───────────────────────────────────────────────────────────────

interface CategoryFormState {
  name: string;
  method: TagCategoryConfig['method'];
  color: string;
  tags: string[];
  blacklist: string[];
  prompt: string;
  count: string;
  isNewTagAllowed: boolean;
}

const DEFAULT_COLOR = '#0891b2';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const normalizeColor = (color?: string): string =>
  color && HEX_RE.test(color) ? color : DEFAULT_COLOR;

const EMPTY_FORM: CategoryFormState = {
  name: '',
  method: 'llm',
  color: DEFAULT_COLOR,
  tags: [],
  blacklist: [],
  prompt: '',
  count: '',
  isNewTagAllowed: false,
};

const toFormState = (name: string, config: TagCategoryConfig): CategoryFormState => ({
  name,
  method: config.method,
  color: normalizeColor(config.color),
  tags: config.tags ?? [],
  blacklist: config.blacklist ?? [],
  prompt: config.prompt ?? '',
  count: config.count !== undefined ? String(config.count) : '',
  isNewTagAllowed: config.is_new_tag_allowed ?? false,
});

const toCategoryConfig = (form: CategoryFormState): TagCategoryConfig => {
  const config: TagCategoryConfig = { method: form.method, color: form.color };
  if (form.tags.length > 0) config.tags = form.tags;

  if (form.method !== 'manual') {
    if (form.blacklist.length > 0) config.blacklist = form.blacklist;
    if (form.count.trim()) config.count = Number(form.count);
    if (form.isNewTagAllowed) config.is_new_tag_allowed = true;
  }

  if (form.method === 'llm' && form.prompt.trim()) config.prompt = form.prompt.trim();

  return config;
};

// ─── Props ────────────────────────────────────────────────────────────────────

export interface TagGenerationConfigProps {
  canManage: boolean;
  onBack?: () => void;
  categories: TagCategories;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
  saveCategories: (next: TagCategories) => Promise<void>;
  sourceType?: string;
  channelId?: string | undefined;
}

// ─── Component ────────────────────────────────────────────────────────────────

export const TagGenerationConfig: React.FC<TagGenerationConfigProps> = ({
  canManage,
  onBack,
  categories,
  isLoading,
  isSaving,
  error,
  saveCategories,
  sourceType = 'desk-email',
  channelId,
}) => {
  const [editingName, setEditingName] = useState<string | null>(null);
  const [form, setForm] = useState<CategoryFormState | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [nameFormatError, setNameFormatError] = useState<string | null>(null);
  const [showNameSuggestions, setShowNameSuggestions] = useState(false);
  const categoryFormRef = useRef<HTMLDivElement>(null);

  // ── Preview state ──────────────────────────────────────────────────────────
  const [testSubject, setTestSubject] = useState('');
  const [testBody, setTestBody] = useState('');
  const [previewResult, setPreviewResult] = useState<GeneratedTagPreviewItem[] | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // ── Category-name autocomplete ─────────────────────────────────────────────
  const isAdding = editingName === '__new__';
  const { catalog } = useCategoryCatalog(isAdding, sourceType);
  const nameSuggestions = isAdding
    ? catalog.filter(entry =>
        form ? entry.name.toLowerCase().includes(form.name.trim().toLowerCase()) : false,
      )
    : [];

  useEffect(() => {
    if (editingName !== null && !(editingName in categories) && editingName !== '__new__') {
      setEditingName(null);
      setForm(null);
    }
  }, [categories, editingName]);

  // ── Actions ────────────────────────────────────────────────────────────────

  const startAdd = () => {
    setEditingName('__new__');
    setForm({ ...EMPTY_FORM });
    setLocalError(null);
    setNameFormatError(null);
  };

  const startEdit = (name: string) => {
    const config = categories[name];
    if (!config) return;
    const nextForm = toFormState(name, config);
    setEditingName(name);
    setForm(nextForm);
    setLocalError(null);
    setNameFormatError(null);
  };

  const cancelEdit = () => {
    setEditingName(null);
    setForm(null);
    setLocalError(null);
    setNameFormatError(null);
  };

  const selectCategoryName = async (entry: CategoryCatalogEntry) => {
    if (!form) return;
    setShowNameSuggestions(false);
    if (Object.keys(categories).some(k => k.toLowerCase() === entry.name.toLowerCase())) {
      setForm({ ...form, name: entry.name });
      setLocalError('A category with this name already exists');
      return;
    }
    const catalogTags = entry.tags ?? [];
    setForm({
      ...form,
      name: entry.name,
      method: entry.method,
      color: normalizeColor(entry.color ?? form.color),
      tags: catalogTags,
      blacklist: entry.blacklist ?? [],
      count: entry.count !== undefined ? String(entry.count) : form.count,
      isNewTagAllowed: entry.is_new_tag_allowed ?? form.isNewTagAllowed,
    });
    setLocalError(null);

    // Fetch all unique tag values ever used for this category and merge into Allowed Tags
    try {
      const historical = await tagsApi.getUniqueTagValues(entry.name, sourceType);
      if (historical.length > 0) {
        const merged = Array.from(new Set([...catalogTags, ...historical]));
        setForm(prev => (prev ? { ...prev, tags: merged } : prev));
      }
    } catch (err) {
      logger.error(LogEvent.FRONTEND_ERROR, {
        type: 'migrated_console_error',
        message: String('[TagGenerationConfig] Failed to fetch historical tag values:'),
        error: err,
      });
    }
  };

  const handleSave = async () => {
    if (!form) return;
    const trimmedName = form.name.trim();

    if (!trimmedName) {
      setLocalError('Category name is required');
      return;
    }
    if (!TAG_FORMAT_REGEX.test(trimmedName)) {
      setLocalError(`Category name ${TAG_FORMAT_MESSAGE}`);
      return;
    }
    const lowerName = trimmedName.toLowerCase();
    if (
      editingName === '__new__' &&
      Object.keys(categories).some(k => k.toLowerCase() === lowerName)
    ) {
      setLocalError('A category with this name already exists');
      return;
    }
    if (
      editingName !== '__new__' &&
      editingName !== null &&
      editingName.toLowerCase() !== lowerName &&
      Object.keys(categories).some(k => k.toLowerCase() === lowerName)
    ) {
      setLocalError('A category with this name already exists');
      return;
    }
    if (form.method === 'manual' && form.tags.length === 0) {
      setLocalError('Allowed tags are required for manual categories');
      return;
    }
    const dupAllowed = findDuplicateTags(form.tags)[0];
    if (dupAllowed) {
      setLocalError(`Tag "${dupAllowed.value}" already exists in Allowed tags`);
      return;
    }
    const dupBlacklist = findDuplicateTags(form.blacklist)[0];
    if (dupBlacklist) {
      setLocalError(`Tag "${dupBlacklist.value}" already exists in Blacklisted tags`);
      return;
    }

    const next: TagCategories = { ...categories };
    if (editingName !== '__new__' && editingName !== null && editingName !== trimmedName) {
      delete next[editingName];
    }
    next[trimmedName] = toCategoryConfig(form);

    try {
      await saveCategories(next);
      cancelEdit();
    } catch {
      /* hook sets error */
    }
  };

  const handleDelete = async (name: string) => {
    const next: TagCategories = { ...categories };
    delete next[name];
    try {
      await saveCategories(next);
      if (editingName === name) cancelEdit();
    } catch {
      /* hook sets error */
    }
  };

  // ── Preview handler ────────────────────────────────────────────────────────
  const handleRunPreview = async () => {
    if (!channelId) return;
    setPreviewResult(null);
    setPreviewError(null);
    if (!hasLlmCategories) {
      setPreviewError('At least one LLM category is required to test tag generation.');
      return;
    }
    setIsPreviewing(true);
    try {
      const tags = await tagsConfigApi.previewTagGeneration(channelId, testSubject, testBody);
      setPreviewResult(tags);
    } catch {
      setPreviewError('Tag generation preview failed. Please try again.');
    } finally {
      setIsPreviewing(false);
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const fieldDisabled = !canManage || isSaving;
  const categoryEntries = Object.entries(categories);
  const showBlacklistAndCount = form?.method !== 'manual';
  const hasLlmCategories = Object.values(categories).some(c => c.method === 'llm');

  useEffect(() => {
    if (isAdding) {
      categoryFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [isAdding]);

  const inputClass =
    'w-full rounded-[10px] border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-desk-accent disabled:opacity-50';

  const renderCategoryForm = (current: CategoryFormState): React.ReactElement => (
    <ConfigFormCard
      formRef={categoryFormRef}
      title={isAdding ? 'New category' : 'Edit category'}
      onCancel={cancelEdit}
      onConfirm={() => void handleSave()}
      confirmLabel={isAdding ? 'Add Category' : 'Save'}
      confirmDisabled={fieldDisabled || !current.name.trim()}
      cancelDisabled={isSaving}
      cancelTrackName='CancelTagCategory'
      confirmTrackName='SaveTagCategory'
      confirmPhTrackId='save_tag_category'
      confirmTrackMetadata={JSON.stringify({
        categoryCount: Object.keys(categories).length,
        isNewCategory: isAdding,
        method: current.method,
        maxTags: current.count.trim() ? Number(current.count) : null,
        allowNewTags: current.isNewTagAllowed,
        allowedTagCount: current.tags.length,
        blacklistCount: current.blacklist.length,
      })}
    >
      <div className='grid grid-cols-2 gap-4 items-start'>
        {/* Category name */}
        <div className='flex flex-col gap-[8px]'>
          <label htmlFor='tag-category-name' className='text-sm text-foreground'>
            Category name<span className='text-red-500'>*</span>
          </label>
          <div className='relative w-full'>
            <input
              id='tag-category-name'
              type='text'
              value={current.name}
              onChange={e => {
                const val = e.target.value;
                setForm({ ...current, name: val });
                const trimmed = val.trim();
                if (trimmed && !TAG_FORMAT_REGEX.test(trimmed)) {
                  setNameFormatError(`Category name ${TAG_FORMAT_MESSAGE}`);
                } else {
                  setNameFormatError(null);
                }
              }}
              onFocus={() => setShowNameSuggestions(true)}
              onBlur={() => setShowNameSuggestions(false)}
              placeholder='eg. topic'
              disabled={fieldDisabled}
              autoComplete='off'
              className={inputClass}
              data-track-category='DeskSettings'
              data-track-name='TagCategoryName'
            />
            {nameFormatError && <p className='mt-1 text-xs text-red-500'>{nameFormatError}</p>}
            {showNameSuggestions && nameSuggestions.length > 0 && (
              <div className='absolute left-0 top-full z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-[10px] border border-border bg-background py-1 shadow-lg'>
                {nameSuggestions.map(entry => (
                  <button
                    key={entry.name}
                    type='button'
                    onMouseDown={e => {
                      e.preventDefault();
                      void selectCategoryName(entry);
                    }}
                    className='flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-foreground hover:bg-accent'
                  >
                    <span
                      className='size-2 rounded-full'
                      style={{ backgroundColor: normalizeColor(entry.color) }}
                      aria-hidden='true'
                    />
                    {entry.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Method */}
        <div className='flex flex-col gap-[8px]'>
          <label htmlFor='tag-category-method' className='text-sm text-foreground'>
            Method
          </label>
          <Select
            value={current.method}
            onValueChange={value =>
              setForm({ ...current, method: value as TagCategoryConfig['method'] })
            }
            disabled={fieldDisabled}
          >
            <SelectTrigger
              id='tag-category-method'
              className='w-full rounded-[10px] border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-hidden focus:ring-1 focus:ring-desk-accent'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className='rounded-[10px]'>
              {TAG_METHODS.map(m => (
                <SelectItem key={m.value} value={m.value} className='rounded-[8px]'>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Color */}
      <div className='flex flex-col gap-[8px]'>
        <label htmlFor='tag-category-color' className='text-sm text-foreground'>
          Color
        </label>
        <div className='flex items-center gap-3'>
          <input
            id='tag-category-color'
            type='color'
            value={current.color}
            onChange={e => setForm({ ...current, color: e.target.value })}
            disabled={fieldDisabled}
            className='size-8 rounded cursor-pointer disabled:opacity-50 border border-border bg-background'
            data-track-category='DeskSettings'
            data-track-name='TagCategoryColor'
          />
          <span className='text-xs text-desk-helper font-mono'>{current.color}</span>
        </div>
      </div>

      {/* LLM prompt */}
      {current.method === 'llm' && (
        <div className='flex flex-col gap-[8px]'>
          <label htmlFor='tag-category-prompt' className='text-sm text-foreground'>
            Prompt <span className='text-muted-foreground'>(optional)</span>
          </label>
          <textarea
            id='tag-category-prompt'
            value={current.prompt}
            onChange={e => setForm({ ...current, prompt: e.target.value })}
            placeholder='Describe how to choose tags for this category'
            spellCheck={false}
            disabled={fieldDisabled}
            className={`h-[100px] ${inputClass}`}
            data-track-category='DeskSettings'
            data-track-name='TagCategoryPrompt'
          />
        </div>
      )}

      {/* Allowed tags — required for manual, optional for others */}
      <div className='flex flex-col gap-[8px]'>
        <label htmlFor='tag-category-allowed-tags' className='text-sm text-foreground'>
          Allowed tags
          {current.method === 'manual' ? (
            <span className='text-red-500'>*</span>
          ) : (
            <span className='text-muted-foreground'> (optional)</span>
          )}
        </label>
        <TagChipInput
          id='tag-category-allowed-tags'
          value={current.tags}
          onChange={tags => setForm({ ...current, tags })}
          onDuplicate={tag => setLocalError(`Tag "${tag}" already exists in Allowed tags`)}
          placeholder='eg. billing, login, feature-request'
          disabled={fieldDisabled}
          data-track-category='DeskSettings'
          data-track-name='TagCategoryAllowedTags'
        />
      </div>

      {/* Blacklist / max tags / allow new — hidden for manual */}
      {showBlacklistAndCount && (
        <>
          <div className='flex flex-col gap-[8px]'>
            <label htmlFor='tag-category-blacklist' className='text-sm text-foreground'>
              Blacklisted tags <span className='text-muted-foreground'>(optional)</span>
            </label>
            <TagChipInput
              id='tag-category-blacklist'
              value={current.blacklist}
              onChange={blacklist => setForm({ ...current, blacklist })}
              onDuplicate={tag => setLocalError(`Tag "${tag}" already exists in Blacklisted tags`)}
              placeholder='eg. spam'
              disabled={fieldDisabled}
              data-track-category='DeskSettings'
              data-track-name='TagCategoryBlacklist'
            />
          </div>

          <div className='flex flex-col gap-[8px]'>
            <label htmlFor='tag-category-max-tags' className='text-sm text-foreground'>
              Max tags <span className='text-muted-foreground'>(optional)</span>
            </label>
            <input
              id='tag-category-max-tags'
              type='number'
              min={1}
              step={1}
              value={current.count}
              onChange={e => setForm({ ...current, count: e.target.value.replace(/[^0-9]/g, '') })}
              onKeyDown={e => {
                if (['.', 'e', 'E', '+', '-'].includes(e.key)) e.preventDefault();
              }}
              placeholder='eg. 3'
              disabled={fieldDisabled}
              className={`max-w-[120px] ${inputClass}`}
              data-track-category='DeskSettings'
              data-track-name='TagCategoryMaxTags'
            />
          </div>

          <label className='flex items-center gap-2 text-sm text-foreground'>
            <input
              type='checkbox'
              checked={current.isNewTagAllowed}
              onChange={e => setForm({ ...current, isNewTagAllowed: e.target.checked })}
              disabled={fieldDisabled}
              data-track-category='DeskSettings'
              data-track-name='TagCategoryAllowNewTags'
            />
            Allow new tags to be created
          </label>
        </>
      )}
    </ConfigFormCard>
  );

  const rowGridClass =
    'grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1.5fr)_minmax(72px,100px)] gap-x-4 min-w-lg';

  return (
    <div className='flex flex-col gap-[16px]'>
      {onBack && (
        <ConfigBackButton
          label='Configure Tag Generation'
          onClick={onBack}
          trackName='BackFromTagGenerationConfig'
        />
      )}

      {(localError ?? error) && <ConfigErrorBanner>{localError ?? error}</ConfigErrorBanner>}

      <ConfigSectionHeading
        title='Tag Generation'
        description='Each incoming email on this desk is tagged with the categories below. LLM categories pick tags with their prompt and allowed/blacklisted tags; manual categories are applied by agents from their allowed tags.'
      />

      {channelId && (
        <TestClassificationForm
          title='Test tag generation'
          subjectValue={testSubject}
          onSubjectChange={setTestSubject}
          bodyValue={testBody}
          onBodyChange={setTestBody}
          isPreviewing={isPreviewing}
          onRunPreview={() => void handleRunPreview()}
          subjectTrackName='TagPreviewSubject'
          bodyTrackName='TagPreviewBody'
          runTrackName='RunTagPreview'
        >
          {previewError && <div className='text-sm text-destructive'>{previewError}</div>}
          {previewResult !== null && (
            <div className='rounded-[10px] bg-background border border-border p-3 space-y-2 text-sm'>
              <div className='font-medium text-foreground'>Preview result</div>
              {previewResult.length === 0 ? (
                <div className='text-desk-helper'>No tags generated for this email.</div>
              ) : (
                <div className='flex flex-col gap-[8px]'>
                  {Object.entries(
                    previewResult.reduce<Record<string, GeneratedTagPreviewItem[]>>((acc, item) => {
                      (acc[item.category] ??= []).push(item);
                      return acc;
                    }, {}),
                  ).map(([category, items]) => (
                    <div key={category} className='flex flex-wrap items-center gap-[6px]'>
                      <CategoryLabel name={category} color={categories[category]?.color} />
                      {items.map(item => (
                        <TagChip
                          key={`${item.category}:${item.tag}`}
                          tag={item.tag}
                          color={categories[item.category]?.color}
                          reason={item.reason}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </TestClassificationForm>
      )}

      <ConfigListCard
        title='Tag Categories'
        addLabel='Add category'
        onAdd={canManage && editingName === null ? startAdd : undefined}
        addTrackName='AddTagCategory'
      >
        <div className='overflow-x-auto -mx-1 px-1'>
          <div className={`${rowGridClass} px-4 pb-[8px]`}>
            <div className='text-desk-helper pb-2'>Category</div>
            <div className='text-desk-helper pb-2'>Method</div>
            <div className='text-desk-helper pb-2'>Tags</div>
            <div />
          </div>

          {isLoading && <div className='px-4 py-2 text-sm text-desk-helper'>Loading...</div>}

          {!isLoading && categoryEntries.length === 0 && !isAdding && (
            <div className='px-4 py-2 text-sm text-desk-helper'>No categories configured yet.</div>
          )}

          {categoryEntries.map(([name, config]) => {
            if (editingName === name && form) {
              return <div key={name}>{renderCategoryForm(form)}</div>;
            }

            const summary = [
              config.tags?.length ? `${config.tags.length} allowed` : null,
              config.blacklist?.length ? `${config.blacklist.length} blacklisted` : null,
              config.count !== undefined ? `max ${config.count}` : null,
            ]
              .filter(Boolean)
              .join(' · ');

            return (
              <div
                key={name}
                className={`${rowGridClass} items-center rounded-[10px] hover:bg-muted/60 transition-colors group px-4 py-2`}
              >
                <div className='flex items-center gap-2 text-sm text-foreground min-w-0'>
                  <span
                    className='size-2 rounded-full shrink-0'
                    style={{ backgroundColor: normalizeColor(config.color) }}
                    aria-hidden='true'
                  />
                  <span className='truncate'>{name}</span>
                </div>
                <div className='text-sm text-foreground min-w-0'>
                  {TAG_METHODS.find(m => m.value === config.method)?.label ?? config.method}
                </div>
                <div className='text-sm text-foreground min-w-0 truncate'>{summary || '—'}</div>
                {canManage && (
                  <ConfigRowActions
                    onEdit={() => startEdit(name)}
                    onDelete={() => void handleDelete(name)}
                    editTitle={`Edit ${name}`}
                    deleteLabel={`Delete ${name}`}
                    editTrackName='EditTagCategory'
                    deleteTrackName='DeleteTagCategory'
                    deletePhTrackId='delete_tag_category'
                    disabled={editingName !== null || isSaving}
                  />
                )}
              </div>
            );
          })}
        </div>

        {canManage && isAdding && form && renderCategoryForm(form)}
      </ConfigListCard>
    </div>
  );
};
