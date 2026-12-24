
/**
 * Flow UI Types v2 — Structured JSON-based UI rendering system
 */

// ============================================================================
// COMPONENT TYPE UNION
// ============================================================================

export type FlowComponentType =
  | 'text'
  | 'heading'
  | 'button'
  | 'input'
  | 'textarea'
  | 'dropdown'     // single-option dropdown (was 'select')
  | 'select'       // single-option radio group (was 'radio')
  | 'multiselect'  // multi-option checkbox group (was 'checkbox')
  | 'date'
  | 'row'
  | 'column'
  | 'card'
  | 'divider'
  | 'image'
  | 'link'
  | 'table'
  | 'plan'
  | 'pr'
  | 'pr_approval'
  | 'call_schedule'
  | 'user_question'
  | 'code'
  | 'diff'
  | 'ticket'
  | 'chart'
  | 'agent'
  | 'mcpConfigure'
  | 'slash_command_artifact'
  | 'agent_summary'
  | 'mcp_suggest'
  | 'provider_suggest'

export interface FlowComponent {
  id: string;
  type: FlowComponentType;
  props?: Record<string, unknown>;
  children?: FlowComponent[];
  style?: FlowComponentStyle;
  hidden?: boolean | string;
  disabled?: boolean | string;
}

export interface FlowComponentStyle {
  padding?: string;
  margin?: string;
  gap?: string;
  align?: 'left' | 'center' | 'right' | 'stretch';
  width?: string;
  maxWidth?: string;
  minWidth?: string;
  backgroundColor?: string;
  borderRadius?: string;
  border?: string;
  borderLeft?: string;
  /** How a row or column lays out its children. */
  flexWrap?: 'wrap' | 'nowrap';
  justifyContent?: 'flex-start' | 'center' | 'flex-end' | 'space-between';
  alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch';
}

// Plan artifact types (ProposedTodo, ExecTodo, PlanProps, PlanPhase) are defined
// in validation/flowSchema.ts and inferred from the zod schema so the runtime
// contract and the TS types can't drift. Both are re-exported from the package root.

// ============================================================================
// FLOW STATE (v2 — adds loadingComponentIds)
// ============================================================================

export interface FlowState {
  values: Record<string, unknown>;
  touched: Record<string, boolean>;
  errors: Record<string, string>;
  submitting: boolean;
  submitted: boolean;
  history: string[];
  loadingComponentIds: string[];
}

// ============================================================================
// FLOW DEFINITION (v2)
// ============================================================================

export interface FlowDefinition {
  version: '2.0';
  screenId: string;
  title?: string;
  components: FlowComponent[];
  data?: Record<string, unknown>;
  state: FlowState;
}
