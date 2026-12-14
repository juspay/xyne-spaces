// xyne-spaces-mcp ships JS without declarations; these are the two functions the
// importer reuses so it shares the MCP's saved Spaces sign-in and its renewal lock.
declare module "xyne-spaces-mcp/dist/config.js" {
  import type { SpacesClient, SsoSession } from "@xyne/spaces-sdk";
  export interface SpacesConfig {
    baseUrl: string;
    session?: SsoSession;
    sessionSource: string;
    timeoutMs: number;
  }
  export function resolveConfig(): SpacesConfig;
  export function createSpacesSdk(config: SpacesConfig): SpacesClient;
  export function isSessionUsable(session: SsoSession): boolean;
}
