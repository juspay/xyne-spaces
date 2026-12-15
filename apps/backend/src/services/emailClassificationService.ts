/**
 * Email Classification Service
 * Runs AI classification on incoming emails and resolves user group assignments.
 */

import { logger } from '../utils/logger.js';
import { formTextIs } from '@/utils/formEntityText';
import { customFieldActivityRow } from '@/services/ticketCustomFieldActivityService';
import { resolveFormFieldDefinitionsForForm } from '../utils/fieldDefinition.js';
import { EmailClassificationRepository } from '../database/repositories/emailClassificationRepository.js';
import { DatabaseClient } from '../database/client.js';
import { AgentsConfig } from '../agents/config.js';
import { logLLMCallStart, logLLMError } from '../agents/agentLogger.js';
import type {
  ClassificationRawOutput,
  ClassificationResult,
  EmailMetadata,
  TicketClassificationData,
  TicketClassificationDataWithPriority,
  PriorityClassificationResult,
} from '../types/classification.js';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { chatCompletion } from '@/services/llm/llmTransport';
import { composeSafe } from '@/services/encryption/sealedBuilder';
import { readRowFacts } from '@/database/readFacts';
import { ticketDuplicateService } from '@/services/ticketDuplicateService';
import { decide } from '@/services/decision/decide';
import type { DecisionEngine, DecisionTask, TaskFeature, TaskInput } from '@/services/decision/types';
import {
  TicketPriority,
  FormContextType,
  FormEntityType,
  FormFieldType,
  OrgLLMServiceAccountPurpose,
} from '@xyne/shared';
import { joinTextTemplate, priorityPromptTemplate } from '@xyne/spec';
import { UnreadableString, derive } from '@xyne/spec';
import {
  findFormEntityValues,
  upsertFormEntityValue,
} from '@/database/repositories/formEntityValueRepository';

const AGENT_NAME = 'EmailClassification';
const PRIORITY_AGENT_NAME = 'EmailPriorityClassification';
/** The LiteLLM client these agents used: 120s per call, up to 5 attempts with backoff 2s..16s. */
const LLM_TIMEOUT_MS = 120_000;
const LLM_RETRY = { maxAttempts: 5, baseDelay: 2000, maxDelay: 16000 };
const AI_FORM_FIELD_SKIP_KEYS = new Set(['summary', 'parse_reason', 'priority', 'confidence', 'reasoning']);

const OTHER_CATEGORY = 'other';
/** Lowest first, as a score question wants. */
const PRIORITY_LEVELS = [TicketPriority.LOW, TicketPriority.MEDIUM, TicketPriority.HIGH, TicketPriority.CRITICAL];
const PRIORITY_USER_MESSAGE = 'Analyze email and determine priority.';
const ENGINE_NAMES: Record<DecisionEngine, string> = { xor: 'XOR', jev: 'Jev', llm: 'LLM' };

type ClassificationConfig = NonNullable<Awaited<ReturnType<EmailClassificationRepository['findConfigByChannelId']>>>;
type CategoryMapping = Pick<ClassificationConfig['mappings'][number], 'id' | 'category' | 'subCategory'>;

interface LlmOutput {
  output: ClassificationRawOutput;
  model: string;
  usage: { promptTokens: number; completionTokens: number };
}

/**
 * The mapping a category resolves to, by id as the classifiers' choices are, else 'other':
 * the comparable label for a category, whichever engine gave it.
 */
function categoryLabel(mappings: CategoryMapping[], category: string | null, subCategory: string | null): string {
  const sameCategory = mappings.filter(m => m.category.toLowerCase() === category?.toLowerCase());
  const exact = sameCategory.find(m => (m.subCategory ?? '').toLowerCase() === (subCategory ?? '').toLowerCase());
  return (exact ?? sameCategory.find(m => !m.subCategory))?.id ?? OTHER_CATEGORY;
}

/**
 * The email as the category prompt's user message: its headers, then the body. A sealed subject
 * or body (an ingested email) makes it one sealed value, built by joinText.
 */
async function buildUserMessage(
  { emailSubject, emailBody, emailMetadata }: TaskInput,
  workspaceId: string,
): Promise<string | UnreadableString> {
  const headers = [
    emailMetadata?.fromEmail ? `From: ${emailMetadata.fromEmail}` : null,
    emailMetadata?.toEmails?.length ? `To: ${emailMetadata.toEmails.join(', ')}` : null,
    emailMetadata?.ccEmails?.length ? `CC: ${emailMetadata.ccEmails.join(', ')}` : null,
    emailMetadata?.bccEmails?.length ? `BCC: ${emailMetadata.bccEmails.join(', ')}` : null,
    emailMetadata?.replyTo?.length ? `Reply-To: ${emailMetadata.replyTo.join(', ')}` : null,
    emailMetadata?.receivedAt ? `Date: ${emailMetadata.receivedAt}` : null,
  ].filter(Boolean);
  const headerLines = headers.map(line => `${line}\n`).join('');
  if (typeof emailSubject === 'string' && typeof emailBody === 'string') {
    return `${headerLines}Subject: ${emailSubject}\n\n${emailBody}`;
  }
  const part = (value: string | UnreadableString) => (typeof value === 'string' ? value : { sealed: value });
  const result = await composeSafe(
    { template: joinTextTemplate, inputs: { parts: [`${headerLines}Subject: `, part(emailSubject), '\n\n', part(emailBody)] } },
    { workspaceId },
  );
  if (result.unchanged) throw new Error('Classification message: compose returned no value');
  return result.value;
}

/** A plain text as a box, for a template input that takes a sealed value. */
const boxed = (value: string | UnreadableString): UnreadableString =>
  typeof value === 'string' ? UnreadableString.make(value) : value;

/** Default prompt for priority classification */
const DEFAULT_PRIORITY_PROMPT = `You are an expert support ticket prioritizer for a customer support desk.

Analyze the email and assign a priority level based on:
- Urgency indicators (outage, critical, urgent, down, broken, failure, crash, emergency)
- Business impact (revenue loss, customer blocked, production affected, payment failing)
- Time sensitivity (ASAP, immediately, deadline, expires, today, now)
- Number of affected customers (many, widespread, everyone, multiple clients)
- Security concerns (security breach, vulnerability, hack, attack)
- Severity descriptors (major issue, completely down, severe, catastrophic)
- Escalation indicators (escalate, manager, supervisor, urgent attention)

IMPORTANT: Your response must be ONLY a valid JSON object with no markdown formatting.

Email Subject: {subject}

Email Body: {body}

Respond with this exact JSON structure:
{
  "priority": "LOW" | "MEDIUM" | "HIGH" | "CRITICAL",
  "confidence": number between 0.0 and 1.0,
  "reasoning": "Brief explanation of why this priority was chosen"
}`;

export class EmailClassificationService {
  private repo = new EmailClassificationRepository();

  // ─── Classification ────────────────────────────────────────────────────

  /**
   * Run classification on an email using the channel's configured prompt.
   * Returns category, subCategory, rawOutput, and the config for downstream use.
   * Now also includes priority classification when enabled.
   */
  async classify(
    channelId: string,
    /** Sealed when read from the Email row; plain from a preview's sample. */
    emailSubject: string | UnreadableString,
    emailBody: string | UnreadableString,
    {
      ignoreEnabled = false,
      agentsConfig,
      emailMetadata,
      evaluate,
    }: {
      ignoreEnabled?: boolean;
      agentsConfig?: AgentsConfig;
      emailMetadata?: EmailMetadata;
      /** Queue the decisions for the other engines to compare, while DECISION_EVAL_ENABLED is on. */
      evaluate?: boolean;
    } = {}
  ): Promise<{
    result: ClassificationResult & { priority?: PriorityClassificationResult };
    config: any
  } | null> {
    const config = await this.repo.findConfigByChannelId(channelId);
    if (!config || (!config.enabled && !ignoreEnabled)) {
      return null;
    }

    const cacConfig = agentsConfig ?? await AgentsConfig.fetch();
    const modelName = cacConfig.classificationModelName;

    const input: TaskInput = { channelId, emailSubject, emailBody, emailMetadata, modelName };

    try {
      const decideOptions = { agentsConfig: cacConfig, evaluate };

      // Category and priority in parallel. A category failure fails classification; a
      // priority failure only leaves priority unset, as classifyPriority does.
      const categoryPromise = config.classificationEnabled
        ? this.categoryTask(config, input).then((task) => decide(task, decideOptions))
        : Promise.resolve(null);

      const priorityPromise = config.priorityClassificationEnabled
        ? this.priorityTask(config, input).then((task) => decide(task, decideOptions)).catch((error) => {
            logger.error('[PriorityClassification] Priority classification failed', {
              channelId,
              error: error instanceof Error ? error.message : error,
            });
            return null;
          })
        : Promise.resolve(null);

      const [rawOutput, priorityResult] = await Promise.all([
        categoryPromise,
        priorityPromise,
      ]);

      // Empty category intentionally matches no user-group mapping (priority-only mode).
      const category = rawOutput
        ? (this.extractField(rawOutput, config.categoryField) ?? 'Other')
        : '';
      const subCategory = rawOutput && config.subCategoryField
        ? (this.extractField(rawOutput, config.subCategoryField) ?? null)
        : null;

      const result: ClassificationResult & { priority?: PriorityClassificationResult } = {
        category,
        subCategory,
        rawOutput: rawOutput ?? {},
      };

      if (priorityResult) {
        result.priority = priorityResult;
      }

      return { result, config };
    } catch (error) {
      logger.error('[Classification] AI classification failed', {
        channelId,
        error: error instanceof Error ? error.message : error,
      });
      return null;
    }
  }

  /**
   * Run priority classification on an email.
   * Uses the channel's custom prompt if available, otherwise uses default prompt.
   */
  async classifyPriority(
    channelId: string,
    emailSubject: string,
    emailBody: string,
    customPrompt: UnreadableString | null | undefined,
    modelName: string,
    ownerUserId?: string | null,
    /** The desk's workspace: the custom prompt is sealed under its keys. */
    workspaceId?: string,
  ): Promise<PriorityClassificationResult | null> {
    logger.info('[PriorityClassification] classifyPriority STARTED', {
      channelId,
      hasCustomPrompt: !!customPrompt,
      modelName,
    });

    try {
      const prompt = await this.buildPriorityPrompt(customPrompt, emailSubject, emailBody, workspaceId);

      logger.info('[PriorityClassification] Prompt prepared', {
        isCustomPrompt: !!customPrompt,
      });

      const { output } = await this.runPriorityClassificationAgent(prompt, modelName, ownerUserId, workspaceId);
      const result = this.parsePriorityOutput(output);
      logger.info('[PriorityClassification] parsePriorityOutput completed', {
        hasResult: !!result,
        result: result ? {
          priority: result.priority,
          confidence: result.confidence,
        } : null,
      });
      
      return result;
    } catch (error) {
      logger.error('[PriorityClassification] ERROR in classifyPriority', {
        channelId,
        error: error instanceof Error ? error.message : error,
      });
      return null;
    }
  }

  /**
   * The priority prompt with the email filled in; every engine gets exactly this. The desk's own
   * prompt is sealed, so it is filled by the priorityPrompt template (which falls back to
   * the default prompt when it has no text) and comes back sealed, one whole value.
   */
  private async buildPriorityPrompt(
    customPrompt: UnreadableString | null | undefined,
    emailSubject: string | UnreadableString,
    emailBody: string | UnreadableString,
    workspaceId: string | undefined,
  ): Promise<string | UnreadableString> {
    if (!customPrompt && typeof emailSubject === 'string' && typeof emailBody === 'string') {
      return DEFAULT_PRIORITY_PROMPT.replace('{subject}', emailSubject).replace('{body}', emailBody);
    }
    // A sealed email (or the desk's sealed prompt) is filled in by the template, without a custom
    // prompt the default one.
    if (!workspaceId) throw new Error('Priority prompt: the desk workspace is required for its custom prompt or a sealed email');
    const result = await composeSafe(
      {
        template: priorityPromptTemplate,
        inputs: {
          customPrompt: customPrompt ?? null,
          defaultPrompt: DEFAULT_PRIORITY_PROMPT,
          subject: boxed(emailSubject),
          body: boxed(emailBody),
        },
      },
      { workspaceId },
    );
    if (result.unchanged) throw new Error('Priority prompt: compose returned unchanged without a current value');
    return result.value;
  }

  /**
   * Given classification result and config, find the best matching user group from mapping table.
   * Matches by category first, then subCategory keywords. Falls back to catch-all (null subCategory).
   */
  async resolveUserGroup(result: ClassificationResult, config: any): Promise<string | null> {
    if (!config) return null;

    const mappings = config.mappings.filter(
      (m: { category: string }) => m.category.toLowerCase() === result.category.toLowerCase()
    );

    if (mappings.length === 0) return null;

    // Try to find a subCategory match first
    if (result.subCategory) {
      const subCatLower = result.subCategory.toLowerCase();
      for (const mapping of mappings) {
        if (!mapping.subCategory) continue;
        const keywords = mapping.subCategory.split(',').map((k: string) => k.trim().toLowerCase());
        const matches = keywords.some((kw: string) => subCatLower.includes(kw) || kw.includes(subCatLower));
        if (matches) {
          return mapping.userGroupId;
        }
      }
    }

    // Fall back to catch-all row (subCategory is null)
    const catchAll = mappings.find((m: { subCategory: string | null }) => !m.subCategory);
    return catchAll?.userGroupId ?? null;
  }

  /**
   * Store classification result on the ticket.
   * Respects isManualOverride — if already manually overridden, updates rawOutput but not resolvedGroupId.
   * Also stores priority classification data if available.
   */
  async storeOnTicket(
    ticketId: string,
    result: ClassificationResult & { priority?: PriorityClassificationResult },
    resolvedGroupId: string | null,
    opts: { config?: { categoryField?: string; subCategoryField?: string | null }; actorId?: string | null } = {},
  ): Promise<void> {
    const ticket = await this.repo.findTicketById(ticketId);
    if (!ticket) return;

    const existing = ticket.classificationData as TicketClassificationData | null;
    const isManualOverride = existing?.isManualOverride ?? false;

    const classificationData: TicketClassificationDataWithPriority = {
      category: result.category,
      subCategory: result.subCategory,
      resolvedGroupId: isManualOverride ? (existing?.resolvedGroupId ?? resolvedGroupId) : resolvedGroupId,
      isManualOverride,
      classifiedAt: new Date().toISOString(),
      rawOutput: result.rawOutput,
    };

    // Include priority data if available
    if (result.priority) {
      classificationData.priority = result.priority.priority;
      classificationData.priorityConfidence = result.priority.confidence;
      classificationData.priorityReasoning = result.priority.reasoning;
    }

    await this.repo.updateTicketClassificationData(ticketId, classificationData);

    // Populate Additional Form Fields generically from raw AI output
    const writtenFieldIds = await this.populateFormFields(ticketId, result.rawOutput, {
      // The category/sub-category keys already have dedicated storage (ticket.aiCategory /
      // aiSubCategory) and their own UI. Writing them into a same-named form field too would
      // silently clobber whatever else owns that field (e.g. an automation).
      skipFieldNames: [opts.config?.categoryField, opts.config?.subCategoryField],
      actorId: opts.actorId ?? null,
    }).catch((err) => {
      logger.warn('[Classification] populateFormFields failed (non-fatal)', {
        ticketId,
        error: err instanceof Error ? err.message : err,
      });
      return [] as string[];
    });

    // Classification is the only path where a machine writes to a ticket AFTER creation,
    // so it is the one point worth re-evaluating duplicates: detection already ran at
    // creation (project-wide, since an inbound email carries no field values), and if the
    // AI has now filled a scope key, a scoped pass can find what that run could not.
    // Append-only — the creation-time result stands, this adds to it. No-ops unless a
    // configured scope field actually moved, so the extra LLM call is never spent for
    // nothing. Fire-and-forget: duplicate detection must never fail classification.
    if (writtenFieldIds.length > 0) {
      void ticketDuplicateService.rerunDuplicateDetectionForTicket({
        ticketId,
        updatedFieldIds: writtenFieldIds,
      });
    }
  }

  /**
   * Manually override AI classification values (category + subCategory).
   * Re-resolves user group from new category and updates ticket.userGroupId.
   * Returns the new resolved group ID (or null if no match).
   */
  async overrideClassificationValues(
    ticketId: string,
    channelId: string,
    category: string,
    subCategory: string | null
  ): Promise<string | null> {
    const ticket = await this.repo.findTicketById(ticketId);
    if (!ticket) return null;

    const existing = (ticket.classificationData ?? {}) as Partial<TicketClassificationData>;

    const updated: TicketClassificationData = {
      category,
      subCategory,
      resolvedGroupId: existing.resolvedGroupId ?? null,
      isManualOverride: true,
      classifiedAt: existing.classifiedAt ?? new Date().toISOString(),
      rawOutput: existing.rawOutput ?? {},
    };

    // Fetch config to re-resolve user group from the new category
    const config = await this.repo.findConfigByChannelId(channelId);
    const newResolvedGroupId = await this.resolveUserGroup({
      category,
      subCategory,
      rawOutput: existing.rawOutput ?? {},
    }, config);

    updated.resolvedGroupId = newResolvedGroupId;
    await this.repo.updateTicketClassificationData(ticketId, updated);

    // Also update ticket.userGroupId so it reflects immediately
    if (newResolvedGroupId) {
      const db = DatabaseClient.getInstance();
      await db.ticket.update({
        where: { id: ticketId },
        data: { userGroupId: newResolvedGroupId },
      });
    }

    return newResolvedGroupId;
  }

  /**
   * Populate ticket's Additional Form Fields from AI raw output.
   * Generic: looks up the form attached to the ticket's board, then matches
   * rawOutput keys against field names — no hardcoding required.
   */
  /**
   * Writes AI output into the ticket's form fields. Returns the ids of the fields it
   * actually changed, so the caller can tell whether a duplicate-scope key moved.
   */
  async populateFormFields(
    ticketId: string,
    rawOutput: ClassificationRawOutput,
    opts: { skipFieldNames?: (string | null | undefined)[]; actorId?: string | null } = {},
  ): Promise<string[]> {
    if (!rawOutput || Object.keys(rawOutput).length === 0) return [];

    const db = DatabaseClient.getInstance();

    // Get ticket's boardId
    const ticket = await db.ticket.findUnique({
      where: { id: ticketId },
      select: { boardId: true, workspaceId: true },
    });
    if (!ticket?.boardId) return [];

    // Find the form mapped to this board for TICKET entity
    const formMapping = await db.formContextMapping.findFirst({
      where: {
        contextId: ticket.boardId,
        contextType: FormContextType.BOARD,
        entityType: FormEntityType.TICKET,
      },
    });
    if (!formMapping) return [];

    // Get all fields for this form (resolved across global + legacy definitions)
    const formFields = await resolveFormFieldDefinitionsForForm(db, formMapping.formId);
    if (formFields.length === 0) return [];

    const now = new Date();
    const skipKeys = new Set(AI_FORM_FIELD_SKIP_KEYS);
    for (const name of opts.skipFieldNames ?? []) {
      const trimmed = name?.trim();
      if (trimmed) skipKeys.add(trimmed);
    }
    const writableFields = formFields.filter(field => !skipKeys.has(field.fieldName));

    // Resolve current visit version so revisits don't overwrite prior-visit form values.
    // Compute the max in code (NULL = version 1): the version column is nullable with no DB
    // default, and ORDER BY version DESC would sort NULLs first in Postgres — a legacy NULL
    // row would masquerade as the latest version.
    const existingValues = await findFormEntityValues(db, {
      where: { entityId: ticketId, entityType: 'TICKET', contextId: ticket.boardId },
    });
    const currentVersion = existingValues.reduce((max, v) => Math.max(max, v.version ?? 1), 1);

    // Prior values at the version we are about to write, so the activity log can show from → to.
    // A STRING field's text is sealed: kept as it is, and compared on its digest.
    const previousValueByFieldId = new Map(
      existingValues
        .filter(v => (v.version ?? 1) === currentVersion)
        .map(v => {
          const value = v.value;
          return [
            v.fieldId,
            value instanceof UnreadableString ? value : Array.isArray(value) ? value.join(',') : value === null ? '' : String(value),
          ];
        }),
    );
    const changes: { fieldName: string; fieldType: string; oldValue: string | UnreadableString | null; newValue: string }[] = [];
    const writtenFieldIds: string[] = [];

    for (const field of writableFields) {
      const aiValue = rawOutput[field.fieldName];
      if (aiValue === undefined || aiValue === null || aiValue === 'null' || aiValue === '') continue;

      const valueStr = String(aiValue).trim();
      if (!valueStr) continue;

      const previousValue = previousValueByFieldId.get(field.id) ?? null;
      // no-op — don't rewrite or log
      if (previousValue instanceof UnreadableString ? await formTextIs(previousValue, valueStr, ticket.workspaceId) : previousValue === valueStr) continue;

      const isMulti = field.fieldType === FormFieldType.MULTI_SELECT || field.fieldType === FormFieldType.USER;
      try {
        await upsertFormEntityValue(db, {
          formId: formMapping.formId,
          workspaceId: ticket.workspaceId,
          entityId: ticketId,
          entityType: 'TICKET',
          version: currentVersion,
          fieldId: field.id,
          contextId: ticket.boardId,
          fieldType: field.fieldType,
          value: isMulti ? [valueStr] : valueStr,
          createdAt: now,
          updatedAt: now,
        });
        changes.push({ fieldName: field.fieldName, fieldType: field.fieldType, oldValue: previousValue, newValue: valueStr });
        writtenFieldIds.push(field.id);
      } catch (err) {
        logger.warn('[Classification] Failed to upsert form field value', {
          ticketId,
          fieldName: field.fieldName,
          error: err instanceof Error ? err.message : err,
        });
      }
    }

    // Audit trail: without this the ticket's Activity log still credits whoever wrote the
    // value previously (e.g. "Automation set Category ..."), which is misleading once the AI
    // has overwritten it. Mirrors the shape used by the UPDATE_FORM_FIELDS automation step.
    if (changes.length > 0 && opts.actorId) {
      try {
        // A STRING field's change is sealed (CUSTOM_FIELD_TEXT, customFieldActivityRow).
        const rows = await Promise.all(
          changes.map(change => customFieldActivityRow({ ...change, isAiClassification: true }, ticket.workspaceId)),
        );
        await db.ticketActivity.createMany({
          data: rows.flatMap(row =>
            row ? [{ ticketId, workspaceId: ticket.workspaceId, updatedBy: opts.actorId as string, ...row }] : [],
          ),
        });
      } catch (err) {
        logger.warn('[Classification] Failed to log form field activity', {
          ticketId,
          error: err instanceof Error ? err.message : err,
        });
      }
    }

    logger.info('[Classification] Populated form fields from AI output', {
      ticketId,
      boardId: ticket.boardId,
      formId: formMapping.formId,
      fieldsMatched: writableFields.filter(f => rawOutput[f.fieldName] != null).length,
      totalFields: writableFields.length,
    });

    return writtenFieldIds;
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  /** The task `classify` decided, rebuilt by the evaluation worker; null once the desk has no config. */
  async evaluationTask(feature: TaskFeature, input: TaskInput): Promise<DecisionTask<unknown> | null> {
    const config = await this.repo.findConfigByChannelId(input.channelId);
    if (!config) return null;
    return feature === 'email_category' ? await this.categoryTask(config, input) : await this.priorityTask(config, input);
  }

  /**
   * Category as one decision. The LLM gets the desk's classification prompt as system and the
   * email as user; XOR and Jev get the same two, plus the answer list they need: the desk's
   * mapping rows and other. Not put to them when the desk has no mappings or no prompt.
   */
  private async categoryTask(config: ClassificationConfig, input: TaskInput): Promise<DecisionTask<ClassificationRawOutput>> {
    const { mappings, categoryField, subCategoryField, classificationPrompt, workspaceId } = config;
    const userMessage = await buildUserMessage(input, workspaceId);
    const criteria = {
      ...Object.fromEntries(mappings.map(m => [m.id, m.subCategory ? `${m.category}: ${m.subCategory}` : m.category])),
      [OTHER_CATEGORY]: 'Other',
    };
    // The prompt is sealed: whether it has text comes as a fact.
    const promptHasText =
      typeof classificationPrompt === 'string'
        ? classificationPrompt.trim().length > 0
        : !(
            await readRowFacts(
              'EmailChannelPreference',
              { classificationPrompt },
              { classificationPrompt: { textIsEmpty: derive.textIsEmpty } },
              workspaceId,
            )
          ).classificationPrompt?.textIsEmpty;
    const askable = mappings.length > 0 && promptHasText;

    return {
      feature: 'email_category',
      input,
      question: askable
        ? {
            state: userMessage,
            questions: { category: { type: 'choice', instructions: classificationPrompt, criteria } },
            workspaceId,
          }
        : null,
      readAnswers: ({ category }) => {
        if (category?.type !== 'choice') return null;
        const mapping = mappings.find(m => m.id === category.choice);
        return {
          [categoryField]: mapping?.category ?? 'Other',
          ...(subCategoryField && mapping?.subCategory ? { [subCategoryField]: mapping.subCategory } : {}),
        };
      },
      askLlm: async () => {
        const { output, model, usage } = await this.runClassificationAgent(
          classificationPrompt,
          userMessage,
          input.modelName,
          config.ownerUserId,
          workspaceId,
        );
        return { answer: output, model, usage };
      },
      toLabel: output =>
        categoryLabel(
          mappings,
          this.extractField(output, categoryField),
          subCategoryField ? this.extractField(output, subCategoryField) : null,
        ),
    };
  }

  /**
   * Priority as one decision. The LLM gets the priority prompt with the email filled in as
   * system and PRIORITY_USER_MESSAGE as user; XOR and Jev get the same two as a score over
   * LOW..CRITICAL.
   */
  private async priorityTask(config: ClassificationConfig, input: TaskInput): Promise<DecisionTask<PriorityClassificationResult>> {
    const { workspaceId } = config;
    const prompt = await this.buildPriorityPrompt(config.priorityClassificationPrompt, input.emailSubject, input.emailBody, workspaceId);

    return {
      feature: 'email_priority',
      input,
      question: {
        state: prompt,
        questions: { priority: { type: 'score', instructions: PRIORITY_USER_MESSAGE, criteria: PRIORITY_LEVELS } },
        workspaceId,
      },
      readAnswers: ({ priority }, engine) =>
        priority?.type === 'score'
          ? {
              priority: PRIORITY_LEVELS[priority.level],
              confidence: priority.confidence ?? 0.5,
              reasoning: `Scored by ${ENGINE_NAMES[engine]}`,
            }
          : null,
      askLlm: async () => {
        const { output, model, usage } = await this.runPriorityClassificationAgent(prompt, input.modelName, config.ownerUserId, workspaceId);
        return { answer: this.parsePriorityOutput(output), model, usage };
      },
      toLabel: result => result.priority,
    };
  }

  /**
   * The desk's classification prompt (sealed) as system and the email as user, through
   * chatCompletion with the request the agent made before: temperature 0.1, 8192 tokens, no
   * thinking, retried with backoff.
   */
  private async runClassificationAgent(
    systemPrompt: string | UnreadableString,
    userMessage: string | UnreadableString,
    modelName: string,
    ownerUserId: string | null | undefined,
    workspaceId: string,
  ): Promise<LlmOutput> {
    const content = await this.callLlm({
      agentName: AGENT_NAME,
      systemPrompt,
      userMessage,
      modelName,
      ownerUserId,
      workspaceId,
      maxTokens: 8192,
    });
    return { output: this.parseClassificationOutput(content.text), model: modelName, usage: content.usage };
  }

  /** One chat completion on the desk owner's LiteLLM credential, retried as the agents' client did. */
  private async callLlm(request: {
    agentName: string;
    systemPrompt: string | UnreadableString;
    userMessage: string | UnreadableString;
    modelName: string;
    ownerUserId: string | null | undefined;
    workspaceId: string | undefined;
    maxTokens: number;
  }): Promise<{ text: string; usage: LlmOutput['usage'] }> {
    const credential = await orgLLMCredentialService.getCredentialByUserId(
      request.ownerUserId,
      OrgLLMServiceAccountPurpose.DEFAULT,
    );
    if (!credential) {
      throw new Error('LiteLLM credentials are not configured for this organization');
    }

    logLLMCallStart(request.agentName, request.modelName, 'ORG_LITELLM_SERVICE_ACCOUNT');
    for (let attempt = 1; ; attempt++) {
      try {
        const { content, usage } = await chatCompletion({
          credential: { baseUrl: credential.baseUrl, apiKey: credential.apiKey },
          model: request.modelName,
          messages: [
            { role: 'system', content: request.systemPrompt },
            { role: 'user', content: request.userMessage },
          ],
          ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
          options: {
            temperature: 0.1,
            max_tokens: request.maxTokens,
            chat_template_kwargs: { enable_thinking: false },
          },
          timeoutMs: LLM_TIMEOUT_MS,
          operation: request.agentName,
        });
        logger.info(`[${request.agentName}] Success`, { chars: content.length });
        return {
          text: content,
          usage: { promptTokens: usage?.prompt_tokens ?? 0, completionTokens: usage?.completion_tokens ?? 0 },
        };
      } catch (error) {
        if (attempt >= LLM_RETRY.maxAttempts) {
          logLLMError(request.agentName, error);
          throw error;
        }
        const delay = Math.min(LLM_RETRY.maxDelay, LLM_RETRY.baseDelay * 2 ** (attempt - 1));
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  private parseClassificationOutput(content: string): ClassificationRawOutput {
    // Strip <think> blocks and markdown code fences if present
    const cleaned = content
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    // Extract JSON object
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      logger.warn('[Classification] Could not find JSON in AI output', { chars: cleaned.length });
      return {};
    }

    try {
      return JSON.parse(jsonMatch[0]) as ClassificationRawOutput;
    } catch (e) {
      logger.warn('[Classification] Failed to parse classification JSON', { error: e });
      return {};
    }
  }

  private extractField(rawOutput: ClassificationRawOutput, fieldName: string): string | null {
    const value = rawOutput[fieldName.trim()];
    if (value === undefined || value === null || value === 'null') return null;
    return String(value).trim() || null;
  }

  // ─── Priority Classification Helpers ──────────────────────────────────────

  /**
   * The priority prompt with the email filled in (sealed when the desk wrote its own) as system
   * and PRIORITY_USER_MESSAGE as user: temperature 0.1, 4096 tokens, no thinking.
   */
  private async runPriorityClassificationAgent(
    systemPrompt: string | UnreadableString,
    modelName: string,
    ownerUserId?: string | null,
    workspaceId?: string,
  ): Promise<LlmOutput> {
    logger.info('[PriorityClassification] Starting LLM call', { modelName });
    const content = await this.callLlm({
      agentName: PRIORITY_AGENT_NAME,
      systemPrompt,
      userMessage: PRIORITY_USER_MESSAGE,
      modelName,
      ownerUserId,
      workspaceId,
      maxTokens: 4096,
    });
    return { output: this.parseClassificationOutput(content.text), model: modelName, usage: content.usage };
  }

  private parsePriorityOutput(rawOutput: ClassificationRawOutput): PriorityClassificationResult | null {
    logger.info('[PriorityClassification] parsePriorityOutput STARTED', {
      rawOutputKeys: Object.keys(rawOutput),
    });

    const priorityRaw = rawOutput['priority'];
    const confidenceRaw = rawOutput['confidence'];
    const reasoningRaw = rawOutput['reasoning'];

    logger.info('[PriorityClassification] Extracted fields', {
      hasPriority: priorityRaw !== undefined && priorityRaw !== null,
      hasConfidence: confidenceRaw !== undefined && confidenceRaw !== null,
      hasReasoning: reasoningRaw !== undefined && reasoningRaw !== null,
    });

    if (!priorityRaw) {
      logger.error('[PriorityClassification] ERROR: priority field is missing or null');
      return null;
    }

    // Parse and validate priority
    const priorityStr = String(priorityRaw).trim().toUpperCase();
    logger.info('[PriorityClassification] Parsed priority string', {
      parsed: priorityStr,
    });

    const validPriorities: TicketPriority[] = [
      TicketPriority.LOW,
      TicketPriority.MEDIUM,
      TicketPriority.HIGH,
      TicketPriority.CRITICAL,
    ];

    const priority = validPriorities.find(p => p === priorityStr);
    if (!priority) {
      logger.error('[PriorityClassification] ERROR: Invalid priority value', { 
        priorityStr,
      });
      return null;
    }

    // Parse confidence (default to 0.5 if invalid)
    let confidence = 0.5;
    if (confidenceRaw !== undefined && confidenceRaw !== null) {
      const confidenceNum = Number(confidenceRaw);
      if (!isNaN(confidenceNum)) {
        confidence = Math.max(0, Math.min(1, confidenceNum));
        logger.info('[PriorityClassification] Parsed confidence', { parsed: confidence });
      } else {
        logger.warn('[PriorityClassification] Confidence is not a valid number, using default');
      }
    } else {
      logger.info('[PriorityClassification] Confidence not provided, using default 0.5');
    }

    // Parse reasoning (default to empty string)
    const reasoning = reasoningRaw ? String(reasoningRaw).trim() : '';
    logger.info('[PriorityClassification] Parsed reasoning', { hasReasoning: reasoning.length > 0 });

    logger.info('[PriorityClassification] parsePriorityOutput SUCCESS', {
      priority,
      confidence,
      reasoningLength: reasoning.length,
    });

    return { priority, confidence, reasoning };
  }
}
