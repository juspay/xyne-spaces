/** Host-owned tool disposal. Call only after all admitted tool invocations join. */
import { Session } from '@xyne/kata-sdk';
import { beginSandboxPwDrain, closeSandboxPwClients } from './tools/sandbox-pw/client.js';

export function beginToolDrain(): void {
  Session.beginDrain();
  beginSandboxPwDrain();
}
export async function closeToolResources(): Promise<void> {
  await closeSandboxPwClients();
  await Session.shutdownAll();
}
