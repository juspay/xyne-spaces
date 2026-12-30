import { createContext, useContext } from 'react';
import type {
  FlowState,
  FlowAction,
  AppActionResponse,
  FlowDefinition,
  SlashCommandArtifactClosed,
} from '@xyne/shared';

export interface FlowMessageContext {
  channelId?: string;
  senderId?: string;
  createdAt?: number;
  surface?: 'channel' | 'thread';
  /** A slash-command artifact's close, recorded in the message's metadata. */
  closed?: SlashCommandArtifactClosed;
}

export interface FlowContextValue {
  state: FlowState;
  data: Record<string, unknown>;
  isSubmitting: boolean;
  /** true when rendered inside the action-response popup */
  compact: boolean;
  updateFieldValue: (name: string, value: unknown) => void;
  setComponentLoading: (componentId: string, loading: boolean) => void;
  validateField: (name: string, value: unknown) => string | null;
  validateAllFields: () => boolean;
  /** Resolves false when the action failed — the caller keeps whatever UI it
   *  would otherwise tear down (an open editor, an expanded preview). */
  executeAction: (action: FlowAction) => Promise<boolean>;
  onAppAction: (response: AppActionResponse) => void;
  messageId: string;
  conversationId: string;
  messageContext?: FlowMessageContext;
}

export interface FlowDraftScope {
  claims: (flow: FlowDefinition) => boolean;
  onCardSeen?: (flow: FlowDefinition) => void;
  valuesForSubmit?: (flow: FlowDefinition, actionId: string) => Record<string, unknown> | null;
  onApplied: (actionId: string, flow: FlowDefinition) => void;
}

export const FlowDraftScopeContext = createContext<FlowDraftScope | null>(null);

export const useFlowDraftScope = (): FlowDraftScope | null => useContext(FlowDraftScopeContext);

export const FlowContext = createContext<FlowContextValue | null>(null);

export const useFlow = (): FlowContextValue => {
  const ctx = useContext(FlowContext);
  if (!ctx) {
    throw new Error('useFlow must be used within FlowContext.Provider');
  }
  return ctx;
};
