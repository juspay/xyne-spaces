/**
 * Every mounted route has a guard() (src/acl/route-guards.ts): run in the image build, after the
 * lint. Exits non-zero on an unguarded route or a stale unguarded.json / unmountedRouters entry.
 * Needs no database: building the routes connects nothing.
 *
 *   npx tsx scripts/check-route-guards.ts
 */
import { checkRouteGuards } from "../src/acl/route-guards.js";

const { routes, problems } = await checkRouteGuards();
if (problems.length > 0) {
  console.error(`[check-route-guards] ${problems.length} problem(s):\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`[check-route-guards] ${routes.length} mounted routes, each with its guard`);
process.exit(0);
