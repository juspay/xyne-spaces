import { BoardType, FLOW_STAGE_NAMES, FlowPlanSchema, TicketStatusV2, validateFlowPlan, type FlowPlan } from '@xyne/shared';
import { api } from '@xyne/spec';
import { BoardRepository } from '@/database/repositories/boardRepository';
import { ProjectRepository } from '@/database/repositories/projectRepository';
import { ContractError, controller } from '@/framework/api';
import { validateFlowDecisionFieldsWithPrisma } from '@/services/flowDecisionFieldValidator';
import { logger } from '@/utils/logger';

/** Creating a board (BoardController before): no req/res, same rules and answers. */

const boardRepository = new BoardRepository();
const projectRepository = new ProjectRepository();

/** POST /boards: answers 201. A flow board gets the fixed flow stages and needs a valid flowPlan. */
export const createBoard = controller(api.boards.create, async (input, reply) => {
    reply.status(201);
  try {
    const { name, description, projectId, stages, boardType, metadata, flowPlan } = input.body;
    const userId = input.user?.id;
    if (!userId) throw new ContractError(401, { error: 'Unauthorized' });

    const project = await projectRepository.findById(projectId.trim());
    if (!project) throw new ContractError(404, { error: 'Project not found' });
    const workspaceId = project.workspaceId;

    let effectiveStages = stages;
    let effectiveFlowPlan: FlowPlan | undefined;
    if (boardType === BoardType.FLOW) {
      if (stages && stages.length > 0) throw new ContractError(400, { error: 'Flow boards do not support custom stages' });
      const parsedPlan = FlowPlanSchema.safeParse(flowPlan);
      if (!parsedPlan.success) throw new ContractError(400, { error: 'Flow boards require a valid flowPlan' });
      try {
        validateFlowPlan(parsedPlan.data);
        await validateFlowDecisionFieldsWithPrisma(parsedPlan.data);
      } catch (error) {
        throw new ContractError(400, { error: error instanceof Error ? error.message : 'Invalid flow plan' });
      }
      effectiveFlowPlan = parsedPlan.data;
      effectiveStages = [
        { name: FLOW_STAGE_NAMES.TODO, sequenceNumber: 1, defaultTicketStatusV2: TicketStatusV2.TODO },
        { name: FLOW_STAGE_NAMES.STARTED, sequenceNumber: 2, defaultTicketStatusV2: TicketStatusV2.STARTED },
        { name: FLOW_STAGE_NAMES.PAUSED, sequenceNumber: 3, defaultTicketStatusV2: TicketStatusV2.PAUSED },
        { name: FLOW_STAGE_NAMES.BACKLOG, sequenceNumber: 4, defaultTicketStatusV2: TicketStatusV2.PAUSED },
        { name: FLOW_STAGE_NAMES.SKIPPED, sequenceNumber: 5, defaultTicketStatusV2: TicketStatusV2.COMPLETED },
        { name: FLOW_STAGE_NAMES.COMPLETED, sequenceNumber: 6, defaultTicketStatusV2: TicketStatusV2.COMPLETED },
        { name: FLOW_STAGE_NAMES.CANCELLED, sequenceNumber: 7, defaultTicketStatusV2: TicketStatusV2.CANCELLED },
      ];
    }

    if (await boardRepository.checkDuplicateName(name.trim(), projectId.trim())) {
      throw new ContractError(409, { error: `Board with name '${name.trim()}' already exists in this project` });
    }
    const board = await boardRepository.createWithStages({
      name: name.trim(),
      description: description?.trim(),
      projectId: projectId.trim(),
      workspaceId,
      createdBy: userId,
      stages: effectiveStages && effectiveStages.length > 0 ? (effectiveStages as never) : undefined,
      boardType: (boardType as BoardType | undefined) || BoardType.DEFAULT,
      ...(metadata !== undefined && { metadata: metadata as never }),
      ...(effectiveFlowPlan !== undefined && { flowPlan: effectiveFlowPlan }),
    });
    return {
      success: true as const,
      message: 'Board created successfully',
      board: {
        id: board.id,
        name: board.name,
        description: board.description,
        boardType: board.boardType,
        projectId: board.projectId,
        createdBy: board.createdBy,
        createdAt: board.createdAt,
        metadata: board.metadata,
        flowPlan: board.flowPlan,
        stages: board.stages?.map((stage) => ({
          id: stage.id,
          name: stage.name,
          eta: stage.eta,
          sequenceNumber: stage.sequenceNumber,
          prStatuses: (stage.prStatuses || []) as unknown[],
          createdAt: stage.createdAt,
        })),
      },
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error creating board:', error);
    if (error instanceof Error && error.message.includes('already exists')) throw new ContractError(409, { error: error.message });
    throw new ContractError(500, { error: 'Internal server error' });
  }
});
