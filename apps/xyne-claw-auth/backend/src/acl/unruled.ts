/**
 * The tables the database rules don't check, each with the reason. Every table needs a rule in
 * acl/models/* or a line here, never both: acl/models.ts fails the type-check otherwise, so adding
 * a table means deciding who may read it.
 *
 * A new table that holds a person's or an org's rows gets a rule in acl/models/*, not a line here.
 * To take a table off this list, give it a rule.
 */
import type { Prisma } from "@prisma/client";

const IDENTITY = "identity and membership: read to build the principal and check roles";
const ROUTING = "which org a workspace belongs to: read to build the principal";
const CATALOG = "platform-wide, the same for every org";
const CONNECTORS = "shared built-ins and each org's custom connectors: scoped by lib/connector-visibility.ts";
const WORKSPACE = "keyed by Spaces workspace, not org";

export const UNRULED = {
  // Identity
  User: IDENTITY,
  Organization: IDENTITY,
  OrgMember: IDENTITY,
  UserRole: IDENTITY,
  UserSurfaceIdentity: IDENTITY,
  GatewayIdentity: "links a gateway's external user to a person, read when a gateway run starts",
  // Catalogs
  Surface: CATALOG,
  Tool: CONNECTORS,
  Gateway: CATALOG,
  McpServer: CONNECTORS,
  LlmModelPrice: CATALOG,
  // Workspace-keyed (entity extraction, not mounted)
  EntityTypeDefinition: WORKSPACE,
  EntityExtractionRun: WORKSPACE,
  // Routing, sign-in and shared rows
  ConnectedSurface: ROUTING,
  LocalHarnessDevice: "a person's computer: its token is how it signs in, so it is read before there is a principal",
  ServiceRegistry: "keyed by gateway tenant, shared by every org",
  SurfaceTenantLink: ROUTING,
  XyneColleagueConfig: CATALOG,
} satisfies { [M in Prisma.ModelName]?: string };
