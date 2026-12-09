/** A connector tool's listing entry (claw-auth's McpToolInfo). */
export interface ConnectorToolInfo {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  /** The tool declares it never mutates anything (claw's read palettes). */
  readonly readOnly?: boolean;
}
