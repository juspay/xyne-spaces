/**
 * Control commands sent in a Spaces message (`/clear`, `/stop`, `/status` …). claw-auth never has
 * the message's text: the sender's device signed the command beside the message, and the data plane
 * checks it before anything is done (for `/clear`, when the runtime asks).
 */
import { isPausedCommand } from "xyne-claw-shared/task-command-names";
import { checkCommand, DataPlaneError, type SignedCommand } from "../data-plane.js";
import { errMsg } from "../errors.js";
import { CommandFailed, commandRefused, type WebhookCommandCtx } from "./context.js";
import { handleWebhookCommands } from "./index.js";

/** Carry out `signed`, replying in the thread. With nothing done, it throws why:
 *  CommandNotApproved, CommandUsed or CommandFailed. */
export async function handleSignedCommand(ctx: Omit<WebhookCommandCtx, "userText" | "taskCommandText" | "immediateTaskCommand" | "autoGoalEnabled" | "isTwin" | "signed">, signed: SignedCommand): Promise<void> {
  const { command } = signed;
  if (command !== "/clear") {
    try {
      await checkCommand(signed, ctx.agent, ctx.payload.userId, ctx.payload.conversationId);
    } catch (err) {
      if (err instanceof DataPlaneError && err.status === 403) throw commandRefused(err.reason ?? err.message);
      ctx.log.warn("command not checked", { command, error: errMsg(err) });
      await ctx.reply(`I couldn't run \`${command}\` just now. Please try again.`, "Failed to post the command's reply");
      throw new CommandFailed(errMsg(err));
    }
  }
  if (isPausedCommand(command)) {
    await ctx.reply(`**${command} is paused for now.**`, "Failed to send the paused notice");
    return;
  }
  await handleWebhookCommands({ ...ctx, signed, userText: command, taskCommandText: command, immediateTaskCommand: false, autoGoalEnabled: false, isTwin: false });
}
