// plaintext-format parts: @xyne/transform (utils/flowUI). Re-exported here so existing imports keep working; the rest is client code.
export * from '@xyne/transform/utils/flowUI';
import { FlowComponent, FlowComponentStyle, FlowComponentType, FlowDefinition } from '@xyne/transform/utils/flowUI';

// ============================================================================
// TYPE GUARDS
// ============================================================================

export function isFlowMessage(metadata: unknown): metadata is FlowUIMetadata {
  return (
    typeof metadata === 'object' &&
    metadata !== null &&
    'hasFlowUI' in metadata &&
    (metadata as Record<string, unknown>).hasFlowUI === true
  );
}

export function isFlowDefinition(obj: unknown): obj is FlowDefinition {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'version' in obj &&
    (obj as Record<string, unknown>).version === '2.0' &&
    'screenId' in obj &&
    'components' in obj &&
    Array.isArray((obj as Record<string, unknown>).components)
  );
}

// Backward-compat aliases
/** @deprecated Use FlowComponent */
export type FlowNode = FlowComponent;

/** @deprecated Use FlowComponentType */
export type FlowNodeType = FlowComponentType;

/** @deprecated Use FlowComponentStyle */
export type FlowNodeStyle = FlowComponentStyle;

// ============================================================================
// ACTION DEFINITIONS (v2 — no endpoint/method/headers in JSON)
// ============================================================================

export type FlowAction =
  | { type: 'submit'; actionId: string; successMessage?: string; errorMessage?: string }
  | { type: 'inputChange'; actionId: string; debounceMs?: number }
  | { type: 'update_state'; stateUpdates: Record<string, unknown>; successMessage?: string }
  | { type: 'close_screen'; finalMessage?: string }
  | { type: 'navigate'; target: string }
  | { type: 'copy'; value: string; successMessage?: string };

// ============================================================================
// VALIDATION RULES
// ============================================================================

export interface ValidationRule {
  type: 'required' | 'min' | 'max' | 'minLength' | 'maxLength' | 'pattern' | 'email' | 'custom';
  value?: unknown;
  message: string;
}

export interface SelectOption {
  label: string;
  value: string;
  icon?: string;
  disabled?: boolean;
  description?: string;
}

// ============================================================================
// WIRE TYPES — frontend → Xyne backend
// ============================================================================

export interface ActionRequest {
  actionId: string;
  type: 'submit' | 'inputChange';
  values: Record<string, unknown>;
  context: {
    flowJSON: FlowDefinition;
    messageId: string;
    conversationId: string;
  };
  applyToDraft?: boolean;
  /** The clicking browser's device signature over a write card's tool call (Claw agent cards). */
  deviceSignature?: string;
  /** The clicking browser's device signature for the Claw agent run this click starts. */
  runSignature?: string;
}

// ============================================================================
// WIRE TYPES — Xyne backend → frontend
// ============================================================================

export type AppActionResponse =
  | { type: 'open_screen'; flowJSON: FlowDefinition; message?: string }
  | { type: 'next_screen'; flowJSON: FlowDefinition; message?: string }
  | { type: 'close_screen'; finalMessage?: string; message?: string }
  | {
      type: 'update_screen_data';
      data: Record<string, unknown>;
      componentUpdates?: Record<string, Partial<Pick<FlowComponent, 'props' | 'hidden' | 'disabled'>>>;
    }
  | { type: 'ack'; message?: string }
  | { type: 'error'; message: string; code?: string; retryable?: boolean };

// ============================================================================
// MESSAGE METADATA (v2)
// ============================================================================

export interface FlowUIMetadata {
  hasFlowUI: true;
  flowVersion: '2.0';
  flowId: string;
  appId: string;
  flowJSON: FlowDefinition;
  [key: string]: unknown;
}
