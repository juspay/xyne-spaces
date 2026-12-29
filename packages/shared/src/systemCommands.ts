export const SYSTEM_COMMANDS = [{ name: 'workflow', description: 'Run a workflow' }] as const;

export type SystemCommandName = (typeof SYSTEM_COMMANDS)[number]['name'];
