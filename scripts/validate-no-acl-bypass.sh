set -euo pipefail

# Resolve paths relative to the repo root, not the invoking shell's cwd — this runs as a
# `prebuild` hook, and npm/pnpm invoke package scripts with cwd set to the PACKAGE directory
# (apps/backend), not the repo root, so hardcoded relative paths would silently scan nothing.
# git is the source of truth when it can answer, but this also runs inside the Docker build,
# where .dockerignore keeps .git out of the image — so fall back to the parent of scripts/.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# scripts/ sits at the repo root. Not git rev-parse: in a worktree hook GIT_DIR is set, so it
# answers the cwd and the scan finds no files.
REPO_ROOT="${SCRIPT_DIR%/*}"
ROOT="$REPO_ROOT/apps/backend/src"
ALLOWED_DIR="apps/backend/src/bypassAcl/"
EXCLUDED_RE='(^|/)(node_modules|dist|build|generated)/'
# Where the scope primitives themselves are defined; every use goes through bypassAcl/.
PRIMITIVES_FILE='apps/backend/src/database/tenant/context.ts:'

if [ -t 1 ]; then
  RED='\033[1;31m'; YELLOW='\033[1;33m'; GREEN='\033[1;32m'; RESET='\033[0m'
else
  RED=''; YELLOW=''; GREEN=''; RESET=''
fi

# runAsSystem, runAsServiceActor, runInWorkspace (and the old withWorkspaceScope, runWithContext,
# workspaceScopedRoute, which must not come back), the raw SQL primitives and interactive .$transaction( are
# all checked here — every category is relocated into bypassAcl/.
#
# Interactive .$transaction( is handled separately below: only the callback form hands out a
# `tx` client that skips the ACL extension. The array form ($transaction([...]) or a .map()
# over queries built on the extended client) does not bypass anything and may stay put.
#
# Each entry: human label, grep -E pattern.
declare -a LABELS=(
  "runAsSystem("
  "runAsServiceActor("
  "runInWorkspace("
  "markRequestInWorkspace("
  "runInRequestContext( (opens a user context; each caller is listed in REQUEST_CONTEXT_ALLOWED)"
  "withWorkspaceScope( (use a named op on bypassAcl/base.ts inWorkspace)"
  "runWithContext( (use a named op on bypassAcl/base.ts inWorkspace)"
  "workspaceScopedRoute (use bypassAcl/base.ts inWorkspaceRoute)"
  "raw query/execute calls (incl. *Unsafe, *Typed)"
  "Postgres driver / SQL library import (pg, postgres, knex, kysely, drizzle, ...): SQL that skips Prisma"
  "SQL text sent through .query()/.execute()/.unsafe() (any driver)"
  "Zero's raw pg transaction handle (dbTransaction): runs SQL outside Prisma"
  "asSystem( (no tenant filter; wrap it in a named op in bypassAcl/)"
  "asService( (wrap it in a named op in bypassAcl/)"
  "inWorkspace( (wrap it in a named op in bypassAcl/)"
  "inWorkspaceRoute( (wrap it in a named op in bypassAcl/)"
  "forEachWorkspace( (wrap it in a named op in bypassAcl/)"
  "findWorkspacesWhere( (runs a callback as the service in every workspace; wrap it in a named op in bypassAcl/)"
  "importing a bypassAcl scope helper (asSystem/asService/inWorkspace/inWorkspaceRoute/forEachWorkspace/findWorkspacesWhere) outside bypassAcl/, by any path or alias"
  "namespace or dynamic import of bypassAcl/base or bypassAcl/tenantUtils (reaches the scope helpers as acl.asService(...))"
)
declare -a PATTERNS=(
  'runAsSystem\('
  'runAsServiceActor\('
  'runInWorkspace\('
  'markRequestInWorkspace\('
  'runInRequestContext\('
  'withWorkspaceScope\('
  'runWithContext\('
  'workspaceScopedRoute'
  '\$(query|execute)Raw(Unsafe|Typed)?'
  "(from|import\\(|require\\()[[:space:]]*['\"](pg|pg-promise|pg-pool|postgres|knex|kysely|drizzle-orm[^'\"]*|sequelize|typeorm|slonik|@neondatabase/serverless|@vercel/postgres)['\"]"
  '\.(query|execute|unsafe)\([[:space:]]*['"'"'"`][[:space:]]*(SELECT|INSERT|UPDATE|DELETE|WITH|MERGE|CREATE|ALTER|DROP|TRUNCATE|LOCK|BEGIN|COMMIT|ROLLBACK|SET|VACUUM|COPY|CALL|DO|LISTEN|NOTIFY|EXPLAIN|ANALYZE|REFRESH|GRANT|REVOKE)([^A-Za-z_]|$)'
  '(^|[^A-Za-z0-9_$])dbTransaction([^A-Za-z0-9_$]|$)'
  '(^|[^A-Za-z0-9_$.])asSystem\('
  '(^|[^A-Za-z0-9_$.])asService\('
  '(^|[^A-Za-z0-9_$.])inWorkspace\('
  '(^|[^A-Za-z0-9_$.])inWorkspaceRoute\('
  '(^|[^A-Za-z0-9_$.])forEachWorkspace\('
  '(^|[^A-Za-z0-9_$.])findWorkspacesWhere\('
  '(^|[^A-Za-z0-9_$])(asSystem|asService|inWorkspace|inWorkspaceRoute|forEachWorkspace|findWorkspacesWhere)([^A-Za-z0-9_$]|$).*from[[:space:]]*["'"'"'](@/|(\.\.?/)+)bypassAcl/|^[[:space:]]*(asSystem|asService|inWorkspace|inWorkspaceRoute|forEachWorkspace|findWorkspacesWhere)([[:space:]]+as[[:space:]]+[A-Za-z0-9_$]+)?,?[[:space:]]*$'
  'import[[:space:]]+\*[[:space:]]+as[[:space:]]+[A-Za-z0-9_$]+[[:space:]]+from[[:space:]]*["'"'"'](@/|(\.\.?/)+)bypassAcl/(base|tenantUtils)["'"'"']|(import|require)\([[:space:]]*["'"'"'](@/|(\.\.?/)+)bypassAcl/(base|tenantUtils)["'"'"']'
)
# Zero's own read engine: this file runs SQL that Zero's compiler generates from ZQL on Zero's pg
# pool. Its access control is Zero's, not Prisma's: each query's defineQuery folds the per-table
# read permission into the ZQL before any SQL is generated. Exempt from the direct-SQL patterns
# only (driver import, SQL text, dbTransaction); Prisma raw and every other primitive still apply.
# Pinned to file:line on purpose: any new direct-SQL line in these files, or an edit that moves one
# of these, fails the guard until someone reviews it and updates the line here.
#   zero/server.ts:8      import { Pool } from 'pg' (Zero's pool: every Zero write and read runs on it)
#   zero/server.ts:99     getServerSchema(tx.dbTransaction, ...) (column types for the compiler)
#   zero/server.ts:680    executePostgresQuery(tx.dbTransaction, ...) (Zero's executor for catalog reads)
ZERO_DIRECT_SQL_ALLOWED='apps/backend/src/zero/server\.ts:(8|99|680):'
# Zero's dbTransaction may only be handed, as is, to these bypassAcl/ operations (each takes the
# handle and runs its own SQL on it). Anything else done with the handle is a violation.
DB_TRANSACTION_HANDOFF_ALLOWED='[^A-Za-z0-9_$](lockCanvasRow)\(tx\.dbTransaction,'
# SQL keywords are matched in any case ('select 1' is as much SQL as 'SELECT 1').
CASE_INSENSITIVE_PATTERN='\.(query|execute|unsafe)\('

# runInRequestContext opens a per-user ACL context from any request-shaped object, so outside
# bypassAcl/ only these files may call it: each one passes a real request or an identity resolved
# through bypassAcl (getUserIdentityData + identityRequest). authSessionService passes a verified
# token's user, to look up that user's own session.
REQUEST_CONTEXT_ALLOWED='apps/backend/src/(middleware/upload|queues/callAuditQueue|queues/callCalendarPushQueue|services/authSessionService|services/meetTranscriptService|services/websocketService|workflowsV2/agents/callback)\.ts:'

violations=0

for i in "${!PATTERNS[@]}"; do
  pattern="${PATTERNS[$i]}"
  label="${LABELS[$i]}"

  grep_flags='-rnE'
  case "$pattern" in "$CASE_INSENSITIVE_PATTERN"*) grep_flags='-rniE' ;; esac
  hits=$(grep $grep_flags "$pattern" "$ROOT" --include='*.ts' 2>/dev/null \
    | grep -v "$ALLOWED_DIR" \
    | grep -vE "$EXCLUDED_RE" \
    | grep -v "$PRIMITIVES_FILE" \
    || true)
  case "$label" in
    "Postgres driver / SQL library import"*|"SQL text sent through"*|"Zero's raw pg transaction handle"*)
      [ -n "$hits" ] && hits=$(echo "$hits" | grep -vE "$ZERO_DIRECT_SQL_ALLOWED" || true) ;;
  esac
  if [ "$label" = "Zero's raw pg transaction handle (dbTransaction): runs SQL outside Prisma" ] && [ -n "$hits" ]; then
    hits=$(echo "$hits" | grep -vE "$DB_TRANSACTION_HANDOFF_ALLOWED" || true)
  fi
  if [ "$pattern" = 'runInRequestContext\(' ] && [ -n "$hits" ]; then
    hits=$(echo "$hits" | grep -vE "$REQUEST_CONTEXT_ALLOWED" || true)
  fi

  [ -z "$hits" ] && continue

  if [ "$violations" -eq 0 ]; then
    echo -e "${RED}❌ ACL bypass guard: bypass primitive used outside bypassAcl/${RESET}"
    echo ""
  fi
  violations=$((violations + 1))

  echo -e "  ${YELLOW}${label}${RESET}"
  echo "$hits" | sed 's/^/    /'
  echo ""
done

# --- Interactive .$transaction( -------------------------------------------------------------
# For every `.$transaction(` outside bypassAcl/, look at the first non-blank text after the
# opening paren (which may be on a following line). `[` or `<expr>.map(` means the array form
# (allowed); anything else is a callback, i.e. an interactive transaction (violation).
tx_files=$(grep -rlE '\.\$transaction\(' "$ROOT" --include='*.ts' 2>/dev/null \
  | grep -v "$ALLOWED_DIR" \
  | grep -vE "$EXCLUDED_RE" \
  || true)
tx_hits=""
for f in $tx_files; do
  h=$(awk '
    { lines[NR] = $0 }
    END {
      for (n = 1; n <= NR; n++) {
        l = lines[n]
        if (l !~ /\.\$transaction\(/) continue
        t = l; sub(/^[ \t]+/, "", t)
        if (t ~ /^(\/\/|\*|\/\*)/) continue
        i = index(l, "$transaction(")
        rest = substr(l, i + 13)
        k = n
        while (rest ~ /^[ \t]*$/ && k < NR) { k++; rest = lines[k] }
        sub(/^[ \t]+/, "", rest)
        if (rest ~ /^\[/ || rest ~ /^[A-Za-z_.]+\.map\(/) continue
        printf "%s:%d:%s\n", FILENAME, n, l
      }
    }' "$f")
  [ -n "$h" ] && tx_hits="${tx_hits}${h}"$'\n'
done
if [ -n "$tx_hits" ]; then
  if [ "$violations" -eq 0 ]; then
    echo -e "${RED}❌ ACL bypass guard: bypass primitive used outside bypassAcl/${RESET}"
    echo ""
  fi
  violations=$((violations + 1))
  echo -e "  ${YELLOW}interactive .\$transaction( (callback form)${RESET}"
  echo "$tx_hits" | sed '/^$/d' | sed 's/^/    /'
  echo ""
fi

# --- Generic bypass handles inside bypassAcl/ -----------------------------------------------
# A bypass must be a specific, named operation that owns its logic. An exported function that
# takes a callback returning a Promise ("run this fn without ACL") is a reusable bypass handle
# anyone could call with their own code, without touching bypassAcl/ or its reviewers. Only the
# primitives in base.ts (and the generic helpers in tenantUtils.ts) may take such a callback.
cb_hits=""
cb_files=$(find "$ROOT/bypassAcl" -name '*.ts' ! -name 'base.ts' ! -name 'tenantUtils.ts' 2>/dev/null || true)
for f in $cb_files; do
  h=$(awk '
    { lines[NR] = $0 }
    END {
      for (n = 1; n <= NR; n++) {
        if (lines[n] !~ /^export[ \t]+(async[ \t]+)?(function|const)[ \t]/) continue
        buf = lines[n]; k = n
        while (buf !~ /\)[^()]*\{[ \t]*$/ && buf !~ /=>[ \t]*\{?[ \t]*$/ && k < NR && k < n + 40) { k++; buf = buf " " lines[k] }
        if (buf ~ /[A-Za-z_]+\??[ \t]*:[ \t]*\(.*\)[ \t]*=>[ \t]*(Promise|PromiseLike)/) printf "%s:%d:%s\n", FILENAME, n, lines[n]
      }
    }' "$f")
  [ -n "$h" ] && cb_hits="${cb_hits}${h}"$'\n'
done
if [ -n "$cb_hits" ]; then
  if [ "$violations" -eq 0 ]; then
    echo -e "${RED}❌ ACL bypass guard: bypass primitive used outside bypassAcl/${RESET}"
    echo ""
  fi
  violations=$((violations + 1))
  echo -e "  ${YELLOW}exported bypassAcl/ function takes a callback (generic bypass handle)${RESET}"
  echo "$cb_hits" | sed '/^$/d' | sed 's/^/    /'
  echo ""
fi

# --- Test-only bypass ops -------------------------------------------------------------------
# bypassAcl/testAuthServices.ts holds the scopes of the test login and test fixture routes. Only
# those two controllers may import it (the ops also refuse to run outside test / dev auth).
TEST_OPS_ALLOWED='apps/backend/src/controllers/(testAuthController|testFixturesController)\.ts:'
test_ops_hits=$(grep -rnE "from[[:space:]]*['\"](@/bypassAcl/testAuthServices|\./testAuthServices|\.\./testAuthServices)['\"]" "$ROOT" --include='*.ts' 2>/dev/null \
  | grep -vE "$EXCLUDED_RE" \
  | sed "s#^$REPO_ROOT/##" \
  | grep -vE "^$TEST_OPS_ALLOWED" \
  || true)
if [ -n "$test_ops_hits" ]; then
  if [ "$violations" -eq 0 ]; then
    echo -e "${RED}❌ ACL bypass guard: bypass primitive used outside bypassAcl/${RESET}"
    echo ""
  fi
  violations=$((violations + 1))
  echo -e "  ${YELLOW}bypassAcl/testAuthServices imported outside the test login / test fixture controllers${RESET}"
  echo "$test_ops_hits" | sed 's/^/    /'
  echo ""
fi

if [ "$violations" -gt 0 ]; then
  echo "These are ways to reach the database without going through the Prisma tenant ACL"
  echo "extension (apps/backend/src/database/tenant/acl-extension.ts)."
  echo "Every call site must live in apps/backend/src/bypassAcl/ as a named operation that owns its"
  echo "logic (not a function that takes a callback), importable from elsewhere —"
  echo "see /ACL_BYPASS_AUDIT.md at the repo root for why, and /BYPASS_ACL_EXAMPLES.md for the"
  echo "relocation pattern."
  echo ""
  exit 1
fi

echo -e "${GREEN}✅ ACL bypass guard: no bypass primitives found outside bypassAcl/.${RESET}"
exit 0
