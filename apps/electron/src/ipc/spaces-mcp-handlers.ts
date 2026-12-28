import { ipcMain } from 'electron';
import log from 'electron-log/main';
import { isMainWindowSender } from './handlers';
import {
  approveSpacesMcpClaw,
  cancelSpacesMcpClaw,
  getSpacesMcpStatus,
  resendSpacesMcpCode,
  signInSpacesMcp,
  signOutSpacesMcp,
  submitSpacesMcpCode,
  verifySpacesMcpKey,
  type SpacesMcpSignInResult,
} from '../services/spaces-mcp';

const NOT_MAIN_WINDOW = { ok: false, message: 'Sign in from the main Xyne Spaces window.' } as const;

/** Logged without the session, the code or where it was sent: the outcome and, on failure, why. */
function logOutcome(action: string, result: SpacesMcpSignInResult): void {
  log.info(`[spaces-mcp] ${action}`, {
    ok: result.ok,
    ...(result.status ? { state: result.status.state } : {}),
    ...(result.ok ? {} : { message: result.message }),
  });
}

/**
 * Spaces MCP sign-in, key verification, Claw approval, sign-out and status, for the Developers tab.
 *
 * They act on the user's account and its credential on disk, so only the
 * main window's top-level page may call them. Anywhere else they answer
 * `unavailable`, and the page shows the terminal instructions instead.
 */
export function setupSpacesMcpIpcHandlers(): void {
  // Logged without the session: the outcome and, on failure, why.
  ipcMain.handle('spaces-mcp:status', async (event) => {
    if (!isMainWindowSender(event)) return { state: 'unavailable' };
    const status = await getSpacesMcpStatus();
    log.info('[spaces-mcp] status', {
      state: status.state,
      ...(status.state === 'unreachable' ? { message: status.message } : {}),
    });
    return status;
  });

  ipcMain.handle('spaces-mcp:sign-in', async (event) => {
    if (!isMainWindowSender(event)) return NOT_MAIN_WINDOW;
    const result = await signInSpacesMcp();
    logOutcome('sign-in', result);
    return result;
  });

  ipcMain.handle('spaces-mcp:verify', async (event) => {
    if (!isMainWindowSender(event)) return NOT_MAIN_WINDOW;
    const result = await verifySpacesMcpKey();
    logOutcome('verify', result);
    return result;
  });

  ipcMain.handle('spaces-mcp:submit-code', async (event, code: unknown) => {
    if (!isMainWindowSender(event)) return NOT_MAIN_WINDOW;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return { ok: false, message: 'The code is 6 digits.' };
    const result = await submitSpacesMcpCode(code);
    logOutcome('submit code', result);
    return result;
  });

  ipcMain.handle('spaces-mcp:resend-code', async (event) => {
    if (!isMainWindowSender(event)) return NOT_MAIN_WINDOW;
    const result = await resendSpacesMcpCode();
    logOutcome('resend code', result);
    return result;
  });

  // Approving this computer for Claw: opens Spaces' approval page in the browser; logged without its code.
  ipcMain.handle('spaces-mcp:approve-claw', async (event) => {
    if (!isMainWindowSender(event)) return NOT_MAIN_WINDOW;
    const result = await approveSpacesMcpClaw();
    logOutcome('approve claw', result);
    return result;
  });

  ipcMain.handle('spaces-mcp:cancel-claw', async (event) => {
    if (!isMainWindowSender(event)) return { state: 'unavailable' };
    return cancelSpacesMcpClaw();
  });

  ipcMain.handle('spaces-mcp:sign-out', async (event) => {
    if (!isMainWindowSender(event)) {
      return { ok: false, message: 'Sign out from the main Xyne Spaces window.' };
    }
    const result = await signOutSpacesMcp();
    log.info('[spaces-mcp] sign-out', result.ok ? { ok: true, notice: result.notice } : result);
    return result;
  });
}
