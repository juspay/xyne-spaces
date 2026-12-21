/**
 * Ways around the ACL (src/acl): each rule flags one, and eslint.config.mjs turns it off only for
 * the files listed there, each with its reason. Those lists may only shrink.
 *
 * Which models have a rule is checked by the compiler, not here (src/acl/models.ts).
 */

const IDENTITY_HEADERS = new Set(["x-user-id", "x-spaces-user-id"]);
const RAW_SQL = new Set(["$queryRaw", "$executeRaw", "$queryRawUnsafe", "$executeRawUnsafe"]);

function propertyName(node) {
  if (node.type !== "MemberExpression") return undefined;
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (node.property.type === "Literal" && typeof node.property.value === "string") return node.property.value;
  return undefined;
}

/** `<x>.headers["x-user-id"]` (or the Spaces id). */
function isIdentityHeader(node) {
  return node.type === "MemberExpression" && propertyName(node.object) === "headers" && IDENTITY_HEADERS.has(propertyName(node));
}

const rule = (description, message, create) => ({
  meta: { type: "problem", docs: { description }, messages: { refused: message }, schema: [] },
  create,
});

export default {
  rules: {
    "no-prisma-client": rule(
      "only src/db.ts makes a Prisma client",
      "A new PrismaClient has no ACL backstop: use the client from db.ts",
      (context) => ({
        NewExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "PrismaClient") context.report({ node, messageId: "refused" });
        },
      }),
    ),
    "no-raw-sql": rule(
      "raw SQL only in the files that scope it (acl/raw-scope.ts)",
      "Raw SQL skips the ACL backstop: use the query builder, or scope it with rawScope() and add the file to the raw SQL list in eslint.config.mjs",
      (context) => ({
        MemberExpression(node) {
          if (RAW_SQL.has(propertyName(node))) context.report({ node, messageId: "refused" });
        },
      }),
    ),
    "no-identity-header-write": rule(
      "only the auth gate sets who the caller is",
      "Only the auth gate (middleware/require-auth.ts) sets or clears the caller's identity headers",
      (context) => ({
        AssignmentExpression(node) {
          if (isIdentityHeader(node.left)) context.report({ node, messageId: "refused" });
        },
        UnaryExpression(node) {
          if (node.operator === "delete" && isIdentityHeader(node.argument)) context.report({ node, messageId: "refused" });
        },
      }),
    ),
    "no-service-principal": rule(
      "a service principal (rows across people) only where listed",
      "A service principal reads across people: act as the person (runAs their principal), or add the file to the service list in eslint.config.mjs with its reason",
      (context) => ({
        CallExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "servicePrincipal") context.report({ node, messageId: "refused" });
        },
        Property(node) {
          const key = node.key.type === "Identifier" ? node.key.name : node.key.value;
          if (key === "kind" && node.value.type === "Literal" && node.value.value === "service") context.report({ node, messageId: "refused" });
        },
      }),
    ),
  },
};
