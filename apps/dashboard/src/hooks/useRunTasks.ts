import { useCallback, useMemo } from 'react';
import type { AgentRun } from '../services/claw/clawRunsTypes';
import { runTaskRow, runTaskView, type RunTaskView } from '../services/claw/runTaskText';
import { useListMarkers } from './useListMarkers';

type RunTaskSource = Pick<AgentRun, 'task' | 'agentSlug' | 'conversationId'>;

/**
 * The tasks of the run rows on screen, opened in this browser where they are markers. Pass only
 * the rows that are rendered. The returned reader changes as tasks are opened.
 */
export function useRunTasks(runs: readonly RunTaskSource[]): (run: RunTaskSource) => RunTaskView {
  const rows = useMemo(
    () =>
      runs.flatMap(run => {
        const row = runTaskRow(run);
        return row ? [row] : [];
      }),
    [runs],
  );
  const opened = useListMarkers(rows);
  return useCallback((run: RunTaskSource) => runTaskView(run, opened), [opened]);
}
