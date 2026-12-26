import { classifyToolRisk, getCustomTool, type ToolRiskLevel } from "xyne-claw-shared";
import type { ToolRow } from "./types.js";

/** Our own tools are classed by slug, since their name is a title ("Sandbox Run Command"), and by
 *  their registry's `isWriteTool` when the caller has no `isWrite`. */
export function toolRisk(tool: Pick<ToolRow, "slug" | "name" | "source">, isWrite?: boolean): ToolRiskLevel {
  if (!tool.source.startsWith("custom:")) return classifyToolRisk(tool.name, isWrite);
  return classifyToolRisk(tool.slug, isWrite ?? getCustomTool(tool.slug)?.isWriteTool);
}
