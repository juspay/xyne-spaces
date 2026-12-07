import { useValue } from '@legendapp/state/react';
import { useMemo } from 'react';

import { useProjects } from '@/src/hooks/useProjects';
import { getString, setString } from '@/src/services/localStorage';

import { createChannelDraft$ } from '../state/draft-store';

const LAST_PROJECT_KEY = '@lotus_create_channel_last_project';

type Projects = ReturnType<typeof useProjects>;
type Project = Projects[number];

type ChannelProject = {
  projects: Projects;
  /** The project the channel will be created in, or none while projects load. */
  project: Project | undefined;
};

/**
 * Which project the channel goes in: the one chosen in the tray, else the
 * one the last channel was created in, else the newest.
 *
 * The last one used rather than simply the newest, which is what the sheet
 * defaulted to: people tend to create their channels in the same project, and
 * the newest is often someone else's.
 */
export function useChannelProject(): ChannelProject {
  const projects = useProjects();
  const chosenId = useValue(createChannelDraft$.projectId);

  const project = useMemo(() => {
    const byId = (id: string | null): Project | undefined =>
      id === null ? undefined : projects.find(candidate => candidate.id === id);
    return byId(chosenId) ?? byId(getString(LAST_PROJECT_KEY)) ?? projects[0];
  }, [chosenId, projects]);

  return { projects, project };
}

/** Remember the project a channel was just created in, for the next one. */
export function rememberChannelProject(projectId: string): void {
  setString(LAST_PROJECT_KEY, projectId);
}
