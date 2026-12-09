#!/usr/bin/env bash
set -euo pipefail

# Where the backend may touch an encrypted field's value. A mutator carries an unreadable value as
# an UnreadableString, decides on facts and writes it through tx.mutate; the conversions between
# CEK, DEK, facts and plaintext each have one home:
#
#   CEK -> DEK + facts   encryption provider transformRequest  zero/encryptedMutation.ts (mutators),
#                                                                middleware/encryptedRoute.ts (REST),
#                                                                services/callAi/gatewayLlm.ts (call-AI reply)
#   DEK -> facts         encryption provider deriveFacts        zero/unreadableTransaction.ts (tx.read)
#   DEK -> new DEK       encryption provider compose            services/encryption/sealedBuilder.ts (composeBatch)
#   UnreadableString ->  reveal()                               zero/unreadableTransaction.ts (the write unwrap),
#   its value                                                    services/encryption/sealedBuilder.ts (composeBatch),
#                                                                framework/unreadableResponse.ts (the answer fields
#                                                                the contract marks unreadableString(), as it is sent),
#                                                                services/websocketService.ts (openForSocket: an
#                                                                ephemeral bot message, before it is published to sockets),
#                                                                services/encryption/egress.ts (a request to another
#                                                                service: sealed by the gateway, or direct when it is off),
#                                                                vespa/indexText.ts (a search document field: the Vespa
#                                                                encryption gateway needs the text)
#
# reveal is defined in @xyne/spec, so the packages are checked too: a package helper that
# reveals would hand the backend the value without the backend ever naming reveal. It may appear
# only where it is defined and exported (packages/spec) and in the compose template runner
# (packages/transform), and nowhere in packages/shared.
#
# This guard fails the build when any of them is reached from another file. It runs as the
# backend `prebuild` hook, so it runs in the pre-commit build, in CI and in the image build:
# skipping git hooks does not skip it.
#
# Caught, outside comments and string literals:
#   - reveal: any reference (a call, `reveal as x`, `{ reveal: x } = ...`), by name in brackets
#     (`shared['reveal']`), and any import or require of the unreadable-string module itself;
#   - the provider methods: member access (`.deriveFacts(`, `?.compose(`), by name in brackets
#     (`provider['compose']`), and one-line destructuring (`const { deriveFacts } = provider`).
#     The provider's own definitions (`async compose(...)`) are not member access.

# It also runs from the pre-commit hook, so a commit that touches only the packages is checked.
#
# Paths are resolved from the repo root, not the cwd: pnpm runs `prebuild` in apps/backend, and
# the image build has no .git, so fall back to the parent of scripts/ (as validate-no-acl-bypass.sh).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# scripts/ sits at the repo root. Not git rev-parse: in a worktree hook GIT_DIR is set, so it
# answers the cwd and the scan finds no files.
REPO_ROOT="${SCRIPT_DIR%/*}"
EXCLUDED_RE='(^|/)(node_modules|dist|build|generated|__tests__)/|\.(test|spec)\.tsx?$'

# One rule per line: scanned directory | name | kind (word: any reference, and any import of the
# unreadable-string module; name: any reference only; member: a method of the provider) | allowed
# files, comma-separated, relative to the scanned directory | what to do instead.
# Adding a file needs a reason: it is a place where an encrypted value crosses one of these lines.
# Read without $(...): macOS's bash 3.2 parses a heredoc inside $(...) as code.
IFS= read -r -d '' RULES <<'EOF' || true
apps/backend/src|reveal|word|zero/unreadableTransaction.ts,services/encryption/sealedBuilder.ts,services/encryption/facts.ts,framework/unreadableResponse.ts,services/websocketService.ts,services/encryption/egress.ts,vespa/indexText.ts|Decide on facts: the mutator's `facts`, or tx.read(query, { <column>: { <fact>: derive.<fact> } }). Write the value as it is through tx.mutate, which stores what it holds.
apps/backend/src|transformRequest|member|zero/encryptedMutation.ts,middleware/encryptedRoute.ts,services/callAi/gatewayLlm.ts|A mutator gets its args transformed by defineContractMutator (encryptedMutation.ts); a REST route by encryptedRoute().
apps/backend/src|deriveFacts|member|services/encryption/facts.ts|Ask for the facts with tx.read(query, { <column>: { <fact>: derive.<fact> } }).
apps/backend/src|compose|member|services/encryption/sealedBuilder.ts|Build the value with composeSafe() from services/encryption/sealedBuilder.ts.
packages/shared/src|reveal|name||Shared (client) code never holds an UnreadableString: UnreadableString and reveal live in @xyne/spec.
packages/spec/src|reveal|name|core/unreadable-string.ts,index.ts|Contracts define UnreadableString and never read one: no helper here may reveal on the backend's behalf.
packages/transform/src|reveal|name|compose.ts|Transform code carries an UnreadableString and never reads it: no helper here may reveal on the backend's behalf. The compose template runner (runComposeTemplate) is the one user.
EOF

if [ -t 1 ]; then
  RED='\033[1;31m'; GREEN='\033[1;32m'; RESET='\033[0m'
else
  RED=''; GREEN=''; RESET=''
fi

failed=0

while IFS='|' read -r dir name kind allowed hint; do
  [ -n "$name" ] || continue
  FILES=$(find "$REPO_ROOT/$dir" \( -name '*.ts' -o -name '*.tsx' \) -type f 2>/dev/null | grep -vE "$EXCLUDED_RE" | sort)
  hits=""
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    rel="${file#"$REPO_ROOT"/}"
    case ",$allowed," in *",${rel#"$dir"/},"*) continue ;; esac
    h=$(awk -v rel="$rel" -v name="$name" -v kind="$kind" '
      BEGIN { id = "[A-Za-z0-9_$]" }
      {
        line = $0
        t = line; sub(/^[ \t]+/, "", t)
        # Comment lines, including the body of a /** ... */ block.
        if (t ~ /^(\/\/|\*|\/\*)/) next
        hit = 0
        # By name in brackets, before string literals are blanked: x["name"], x[`name`].
        if (line ~ ("\\[[ \t]*[\"\047`]" name "[\"\047`][ \t]*\\]")) hit = 1
        # reveal: the module itself, from any import, export or require.
        if (kind == "word" && line ~ /unreadable-string/ && line ~ /(import|export|require|from)/) hit = 1
        # Everything else: blank string literals, drop a trailing comment, then look for the name.
        code = line
        gsub(/"([^"\\]|\\.)*"/, "\"\"", code)
        gsub(/\047([^\047\\]|\\.)*\047/, "\047\047", code)
        gsub(/`([^`\\]|\\.)*`/, "``", code)
        sub(/\/\/.*$/, "", code)
        word = "(^|[^A-Za-z0-9_$])" name "([^A-Za-z0-9_$]|$)"
        if ((kind == "word" || kind == "name") && code ~ word) hit = 1
        if (kind == "member") {
          if (code ~ ("\\.[ \t]*" name "([^A-Za-z0-9_$]|$)")) hit = 1
          if (code ~ ("\\{[^}]*" word "[^}]*\\}[ \t]*=([^=>]|$)")) hit = 1
        }
        if (hit) printf "%s:%d:%s\n", rel, NR, line
      }' "$file")
    [ -n "$h" ] && hits="${hits}${h}"$'\n'
  done <<< "$FILES"

  if [ -n "$hits" ]; then
    failed=1
    echo -e "${RED}❌ Unreadable boundary guard: ${name} used outside its files in ${dir}${RESET}"
    echo ""
    echo "$hits" | sed '/^$/d' | sed 's/^/    /'
    echo ""
    echo "  $hint"
    echo "  Allowed in ${dir}: $(echo "$allowed" | sed "s#,#, #g")"
    echo ""
  fi
done <<< "$RULES"

# Raw SQL skips the unreadable layer (apps/backend/src/database/unreadableLayer.ts): its rows come back
# as plain strings. A raw query naming a sealed column (SEALED_COLUMNS) fails here, unless the query
# carries an `unreadable-raw-sql-ok: <reason>` comment saying why its rows never reach code as text.
# The sealed columns: the lists SEALED_COLUMNS uses, in @xyne/spec (core/columns.ts:
# `const <list> = ['a', 'b'] as const;` lines, then `  <Model>: <list>,` inside SEALED_COLUMNS).
SEALED_FILE="$REPO_ROOT/packages/spec/src/core/columns.ts"
if [ -f "$SEALED_FILE" ]; then
  SEALED_COLS=$(awk '
      /^const [A-Za-z_]+ = \[/ { v = $2; l = $0; sub(/^[^[]*\[/, "", l); sub(/\].*$/, "", l); lists[v] = l; next }
      /^export const SEALED_COLUMNS/ { on = 1; next }
      on && /^\}/ { exit }
      on && NF >= 2 { v = $2; gsub(/[ ,]/, "", v); print lists[v] }' "$SEALED_FILE" \
    | grep -o "'[A-Za-z_]*'" | tr -d "'" | sort -u | paste -sd'|' -)
  if [ -z "$SEALED_COLS" ]; then
    echo -e "${RED}❌ Unreadable boundary guard: no sealed columns read from ${SEALED_FILE#"$REPO_ROOT"/}${RESET}"
    exit 1
  fi
  RAW_HITS=""
  while IFS= read -r file; do
    rel="${file#"$REPO_ROOT/"}"
    h=$(awk -v cols="$SEALED_COLS" -v rel="$rel" '
      /\$(queryRaw|executeRaw)(Unsafe)?/ { on = 1; start = NR; text = ""; ticks = 0 }
      on { text = text " " $0; ticks += gsub(/`/, "`") }
      # The query ends at its closing backtick (the second one), or on its own line when its
      # argument is a string (no backtick on the line and the call closes there).
      on && (ticks >= 2 || (NR == start && ticks == 0 && /\)/) || NR - start > 200) {
        on = 0
        if (text !~ /unreadable-raw-sql-ok:/ && match(text, "[^A-Za-z_](" cols ")[^A-Za-z_]")) {
          printf "%s:%d: raw SQL names a sealed column (%s)\n", rel, start, substr(text, RSTART + 1, RLENGTH - 2)
        }
      }' "$file")
    [ -n "$h" ] && RAW_HITS="${RAW_HITS}${h}"$'\n'
  done < <(find "$REPO_ROOT/apps/backend/src" -name '*.ts' | grep -Ev "$EXCLUDED_RE")
  if [ -n "$RAW_HITS" ]; then
    failed=1
    echo -e "${RED}❌ Unreadable boundary guard: raw SQL reads or writes a sealed column${RESET}"
    echo ""
    echo "$RAW_HITS" | sed '/^$/d' | sed 's/^/    /'
    echo ""
    echo "  Read sealed columns through db (they come back as UnreadableString), or add"
    echo "  \`unreadable-raw-sql-ok: <reason>\` in the query when its rows never reach code as text."
    echo ""
  fi
fi

if [ "$failed" -ne 0 ]; then
  echo "Each of these turns an encrypted value into another form (or reads it). They stay in the files"
  echo "above so no other code can see or convert a sensitive value. See scripts/validate-unreadable-boundaries.sh."
  exit 1
fi

echo -e "${GREEN}✅ Unreadable boundary guard: reveal, transformRequest, deriveFacts and compose stay in their files (apps/backend, packages/shared, packages/spec, packages/transform).${RESET}"
exit 0
