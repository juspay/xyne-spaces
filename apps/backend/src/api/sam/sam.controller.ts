import { api } from '@xyne/shared';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { SamTranscriptInput } from '@/vespa/src/types';
import { insertSamTranscriptToVespa } from '@/zero/vespa-injection/tables/sam-transcripts-handler';

/**
 * SAM Transcript Ingestion (controllers/samTranscriptController.ts before): transcripts from the
 * SAM service (Pragati), validated and accepted (202); the Vespa insertion runs in the background.
 */

/**
 * Zod schema for validating SAM transcript payloads
 * Matches SamTranscriptInput interface from vespa types
 */
const ChapterSchema = z.object({
  timestamp: z.string(),
  topic: z.string(),
  content: z.string(),
});

const ActionItemSchema = z.object({
  timestamp: z.string(),
  assignee: z.string(),
  content: z.string(),
  deadLine: z.string().optional(),
});

const QnASchema = z.object({
  timestamp: z.string(),
  questioner: z.string(),
  answerer: z.string(),
  question: z.string(),
  answer: z.string(),
});

const OtherItemSchema = z.object({
  content: z.string(),
  speaker: z.string(),
  tags: z.array(z.string()),
});

const AIAnalysisSchema = z.object({
  summary: z.string(),
  chapters: z.array(ChapterSchema),
  action_items: z.array(ActionItemSchema),
  q_n_a: z.array(QnASchema),
  others: z.array(OtherItemSchema).optional(),
});

const SamTranscriptInputSchema = z.object({
  meetCode: z.string().min(1, 'meetCode is required'),
  participants: z.array(z.string()).min(1, 'participants must have at least one entry'),
  platform: z.string().min(1, 'platform is required'),
  type: z.string().min(1, 'type is required'),
  duration: z.string().min(1, 'duration is required'),
  aiAnalysedData: AIAnalysisSchema,
  dateTime: z.string().min(1, 'dateTime is required'),
  merchants: z.array(z.string()).default([]),
});

async function processTranscriptAsync(transcript: SamTranscriptInput, docId: string): Promise<void> {
  try {
    const result = await insertSamTranscriptToVespa(docId, transcript);

    if (result.success) {
      logger.info('[SamTranscriptController] Successfully inserted transcript into Vespa', {
        docId,
        meetCode: transcript.meetCode,
      });
    } else {
      logger.error('[SamTranscriptController] Failed to insert transcript into Vespa', {
        docId,
        meetCode: transcript.meetCode,
        error: result.error,
      });
    }
  } catch (error) {
    logger.error('[SamTranscriptController] Error in async transcript processing', {
      docId,
      error: error,
    });
  }
}

/** POST /sam/transcript: a meeting transcript to ingest (202 Accepted). */
export const samTranscript = controller(api.sam.transcript, async (input, reply) => {
  try {
    const validationResult = SamTranscriptInputSchema.safeParse(input.body);

    if (!validationResult.success) {
      logger.warn('[SamTranscriptController] Invalid transcript payload received', {
        errors: validationResult.error.flatten(),
        path: input.route.path,
      });
      throw new ContractError(400, {
        error: 'Invalid input',
        details: validationResult.error.flatten(),
      });
    }

    const transcript: SamTranscriptInput = validationResult.data;
    const docId = uuidv4();

    logger.info('[SamTranscriptController] Received transcript for ingestion', {
      docId,
      meetCode: transcript.meetCode,
      participantCount: transcript.participants.length,
      platform: transcript.platform,
      type: transcript.type,
      duration: transcript.duration,
      hasAIAnalysis: !!transcript.aiAnalysedData,
    });

    void processTranscriptAsync(transcript, docId);

    logger.info('[SamTranscriptController] Transcript validated and accepted for processing', {
      docId,
      meetCode: transcript.meetCode,
    });

    reply.status(202);
    return {
      success: true as const,
      message: 'Transcript accepted for ingestion',
      docId,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[SamTranscriptController] Error processing transcript:', error);
    throw new ContractError(500, {
      error: 'Internal server error',
      message: 'Failed to process transcript',
    });
  }
});
