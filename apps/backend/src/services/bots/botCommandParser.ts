import { logger } from '@/utils/logger';
import { botRegistry } from '@/bots/core/bot-registry';
import { isBotCommandContent, parseBotCommandText, stripBotCommandContent } from '@xyne/transform';

export interface BotCommand {
  botName: string;
  parameters: Record<string, string>;
  rawCommand: string;
}

export interface ParsedBotCommand {
  botName: string;
  validatedInput: any;
  inputFlowJson: string;
  rawCommand: string;
}

// Command parsing lives in @xyne/transform (extract/command) so the encryption
// service's command extractor and this parser agree; this class keeps the logging and
// the registry/validation step.
export class BotCommandParser {
  static parseMessage(content: string): BotCommand | null {
    try {
      // Strip HTML tags first, then trim
      const strippedContent = stripBotCommandContent(content);
      logger.info('🔍 [BOT-PARSER] parseMessage called', { contentLength: content.length, strippedLength: strippedContent.length });

      if (!strippedContent.startsWith('/')) {
        logger.info('❌ [BOT-PARSER] Content does not start with /, returning null');
        return null;
      }

      const parsed = parseBotCommandText(content);
      if (!parsed) {
        logger.info('❌ [BOT-PARSER] Regex match failed, returning null');
        return null;
      }

      const { botName, parameters, paramString } = parsed;
      logger.info('✅ [BOT-PARSER] Parsed bot command', { botName, paramsLength: paramString.length });

      const result = {
        botName,
        parameters,
        rawCommand: parsed.rawCommand  // Use stripped content for consistency
      };
      logger.info('✅ [BOT-PARSER] Final parsed result', { botName, parameterCount: Object.keys(parameters).length });
      return result;
    } catch (error) {
      logger.info('❌ [BOT-PARSER] Error parsing bot command:', error);
      logger.error('Failed to parse bot command:', error);
      return null;
    }
  }

  static async parseAndValidate(content: string): Promise<ParsedBotCommand | { error: string; errorFlowJson?: string }> {
    try {
      logger.info('🔍 [BOT-PARSER] parseAndValidate called', { contentLength: content.length });

      // Parse the command
      const command = this.parseMessage(content);
      if (!command) {
        logger.info('❌ [BOT-PARSER] parseMessage returned null');
        return { error: 'Invalid bot command format' };
      }
      logger.info('✅ [BOT-PARSER] Command parsed successfully', { botName: command.botName, parameterCount: Object.keys(command.parameters).length });

      // Get bot from registry
      const botEntry = botRegistry.getBot(command.botName);
      // External sources are listed only to give their names in the UI, in one registry for every
      // workspace. They answer as unknown, so a command can't tell whether another workspace's exists.
      if (!botEntry || botEntry.metadata.category === 'external') {
        logger.info('❌ [BOT-PARSER] Bot not found in registry:', command.botName);
        logger.info('📋 [BOT-PARSER] Available bots:', botRegistry.getAllBots().map(b => b.metadata.name));
        return { error: `Bot '${command.botName}' not found` };
      }
      logger.info('✅ [BOT-PARSER] Bot found in registry:', command.botName);

      // Create bot instance and validate input using bot's validateInputSchema method
      try {
        logger.info('🔧 [BOT-PARSER] Creating bot instance...');
        const botInstance = new botEntry.botClass();
        logger.info('✅ [BOT-PARSER] Bot instance created, validating input...');
        const validationResult = botInstance.validateInputSchema(command.parameters);

        if (validationResult.success) {
          logger.info('✅ [BOT-PARSER] Input validation successful');
          return {
            botName: command.botName,
            validatedInput: validationResult.validatedInput,
            inputFlowJson: validationResult.flowJson,
            rawCommand: command.rawCommand
          };
        } else {
          logger.info('❌ [BOT-PARSER] Input validation failed', { botName: command.botName, flowJsonLength: validationResult.flowJson.length });
          return {
            error: 'Input validation failed',
            errorFlowJson: validationResult.flowJson
          };
        }
      } catch (validationError: any) {
        logger.info('❌ [BOT-PARSER] Bot validation error:', validationError);
        logger.error('Bot validation error:', validationError);
        return { error: `Bot validation failed: ${validationError.message || 'Unknown error'}` };
      }
    } catch (error) {
      logger.info('❌ [BOT-PARSER] Failed to parse and validate bot command:', error);
      logger.error('Failed to parse and validate bot command:', error);
      return { error: 'Failed to process bot command' };
    }
  }

  static isBotCommand(content: string): boolean {
    const isBot = isBotCommandContent(content);
    logger.info('🔍 [BOT-PARSER] isBotCommand called', { contentLength: content.length, result: isBot });
    return isBot;
  }

  static extractBotName(content: string): string | null {
    logger.info('🔍 [BOT-PARSER] extractBotName called', { contentLength: content.length });
    const command = this.parseMessage(content);
    const botName = command?.botName || null;
    logger.info('✅ [BOT-PARSER] extractBotName result:', botName);
    return botName;
  }
}