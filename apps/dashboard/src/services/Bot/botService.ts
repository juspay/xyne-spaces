import axios from 'axios';
import { apiInstance } from '../clients/apiClient';

// ============================================================================
// UNIFIED BOT TYPES (for /bots endpoint)
// ============================================================================

export interface UnifiedBotInfo {
  id: string;
  name: string;
  email: string;
  picture?: string | null;
  description?: string;
  scope?: 'conversation' | 'thread' | 'dm' | 'all';
  runtimeType: 'internal' | 'external';
  dbUserId?: string;
  /** Interaction mode - 'dm' for chat-capable bots, 'execute' for background-only bots */
  interactionMode?: 'dm' | 'execute';
}

export interface ListBotsResponse {
  bots: UnifiedBotInfo[];
  totalCount: number;
}

// ============================================================================
// SERVICE CLASS
// ============================================================================

export class BotService {
  /**
   * List all available bots from the unified catalog
   */
  async listAllBots(options?: {
    scope?: 'conversation' | 'thread' | 'dm' | 'all';
    q?: string;
  }): Promise<UnifiedBotInfo[]> {
    const params = new URLSearchParams();
    if (options?.scope) params.append('scope', options.scope);
    if (options?.q) params.append('q', options.q);

    const endpoint = params.toString() ? `/bots?${params}` : '/bots';
    const response = await apiInstance.get<{ success: boolean; data: ListBotsResponse }>(endpoint);
    return response.data.data?.bots ?? [];
  }

  /**
   * Get bot info by bot ID
   */
  async getBotInfo(botId: string): Promise<UnifiedBotInfo | null> {
    try {
      const response = await apiInstance.get<{ success: boolean; data: UnifiedBotInfo }>(
        `/bots/${botId}`,
      );
      return response.data.data ?? null;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return null;
      }
      throw error;
    }
  }
}

export const botService = new BotService();
