#!/usr/bin/env bash
set -euo pipefail

# Where the backend may touch an encrypted field's value. A mutator carries an unreadable value as
# an UnreadableString, decides on facts and writes it through tx.mutate; the conversions between
# CEK, DEK, facts and plaintext each have one home:
#
#   CEK -> DEK + facts   encryption provider transformRequest  zero/encryptedMutation.ts (mutators),
#                                                                middleware/encryptedRoute.ts (REST),
#                                                                services/callAi/gatewayLlm.ts (call-AI reply)
#                                                                workflowsV2/encryption/workflowTransit.ts (workflow run writes)
#   DEK -> facts         encryption provider deriveFacts        zero/unreadableTransaction.ts (tx.read)
#   DEK -> new DEK       encryption provider compose            services/encryption/unreadableBuilder.ts (composeBatch)
#   UnreadableString ->  one of five doors, exported by @xyne/spec (core/unreadable-string.ts; reveal()
#   its value            itself is not exported): openForZeroWrite, openForPrismaWrite (the database writes),
#                        openForClient (answers, socket events), openForEncryptionService (compose, facts),
#                        openForEgress (requests to other services, the search index). Each door, and each
#                        backend helper that opens through one, may be used only by the files its rule lists.
#
# The doors are defined in @xyne/spec, so the packages are checked too: a package helper that opens
# a value would hand the backend the text without the backend ever naming a door. They appear only
# where they are defined (packages/spec), and nowhere in packages/shared or packages/transform (the
# compose runner gets the inputs as plain strings).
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
# unreadable-string module; name: any reference only; member: a method of the provider; new:
# constructing the class, or aliasing or subclassing it; module: importing or requiring the module) | allowed
# files, comma-separated, relative to the scanned directory, each with its number of uses
# (`file:N`; `file:N/M` when the private overlay replaces the file and the combined build counts
# differently: the public count first) | what to do instead. `name` is an
# extended regular expression without `|` (the packages' rule `openFor[A-Z][A-Za-z]*` names every door).
# Adding a file needs a reason: it is a place where an encrypted value crosses one of these lines.
# The number pins how many lines of that file use the name (import and re-export lines not
# counted): one more use in an allowed file (a new call, a helper that opens a value for other
# files) fails until the number here is changed, and the change shows up in the owners' review.
# A use removed fails too, so the number stays exact. This file is owned in .github/CODEOWNERS,
# so a new allowed file or a new use needs that team's approval.
# Read without $(...): macOS's bash 3.2 parses a heredoc inside $(...) as code.
IFS= read -r -d '' RULES <<'EOF' || true
apps/backend/src|reveal|word||Decide on facts: the mutator's `facts`, or tx.read(query, { <column>: { <fact>: derive.<fact> } }). Write the value as it is through tx.mutate, which stores what it holds.
apps/backend/src|openForZeroWrite|name|zero/unreadableTransaction.ts:1|Door 1, a Zero write: write the value through tx.mutate, which opens it.
apps/backend/src|openForPrismaWrite|name|database/unreadableLayer.ts:2|Door 2, a Prisma write: write the UnreadableString through db, which opens it.
apps/backend/src|openForClient|name|framework/unreadableResponse.ts:2,services/websocketService.ts:1,notification-service/channels/mobilePush.ts:1|Door 3, the answer to the client: mark the response field unreadableString() in its contract, or send a socket event through openForSocket.
apps/backend/src|openForEncryptionService|name|services/encryption/unreadableBuilder.ts:3,services/encryption/facts.ts:1,workflowsV2/encryption/workflowTransit.ts:1,workflowsV2/encryption/workflowForm.ts:2,services/encryption/appSecret.ts:1|Door 4, the encryption service: build the value with composeSafe(), or ask for facts with tx.read / readFacts.
apps/backend/src|openForEgress|name|services/encryption/egress.ts:2,vespa/indexText.ts:1,services/indexing/wireRow.ts:1,services/encryption/appSecret.ts:2|Door 5, a request to another service: send it with sendExternal() (services/encryption/egress.ts); a search document field through textForIndex; a row the indexing worker sends the orchestrator, as stored (services/indexing/wireRow.ts).
apps/backend/src|unwrapColumns|name|zero/unreadableTransaction.ts:2,database/unreadableLayer.ts:2|Opens a row at a database write door: write through tx.mutate or db instead.
apps/backend/src|unwrapForWrite|name|zero/unreadableTransaction.ts:2,api/ysweet/ysweet.controller.ts:1|Opens a row at the Zero write door: write through tx.mutate instead. (ysweet.controller.ts: canvas/open stores the title it opens here; to move to a db write of the UnreadableString.)
apps/backend/src|openForSocket|name|services/websocketService.ts:1,api/apps/slack/chat.controller.ts:1,apps/controllers/chatController.ts:3,apps/core/ephemeralDelivery.ts:1,controllers/channelController.ts:4,controllers/conversationController.ts:4,services/conversationService.ts:2,services/emailService.ts:1,services/shareAgentConversationService.ts:1,services/tickets/kanbanCountsSnapshotService.ts:1|Opens a value at door 3 for a socket event. A new caller needs the owners' review: is the value going to the recipient's socket, right before it is published?
apps/backend/src|openEventField|name|framework/unreadableResponse.ts:1,controllers/summarizeController.ts:1|Opens a server-sent event's sealed field at door 3. A new stream needs the owners' review.
apps/backend/src|openMarkedFields|name|framework/unreadableResponse.ts:2,framework/unreadableEvent.ts:1|Opens the fields a schema marks at door 3, for an answer or an event. Publish an event through eventForWire (framework/unreadableEvent.ts) with its contract from @xyne/spec.
apps/backend/src|textForIndex|name|vespa/indexText.ts:3,zero/vespa-injection/core/mapper.ts:17,services/indexing/fileContent.ts:2,services/indexing/shapeMessage.ts:1,services/indexing/shapeTicket.ts:4,services/indexing/syncThread.ts:1,services/vespaSearch/clawBrain.ts:3,services/brain/brainIndexer.ts:2|Opens a search document field at door 5. Only the Vespa mapper, the indexing orchestrator's shapers (services/indexing) and a file's content (services/indexing/fileContent.ts) build search documents. The brain's searches (services/vespaSearch/clawBrain.ts) pass on what the agent searches for, encrypted, for the gateway to open.
apps/backend/src|encryptedSummaries|name|vespa/src/client/vespaClient.ts:8,api/vespa-search/claw/claw.controller.ts:1,services/indexing/orchestratorServer.ts:2|Asks the encryption gateway for a search's hits as workspace-key ciphertext (X-Vespa-Summaries: encrypted). Only the Claw routes read Vespa hits as they are and re-encrypt them for Claw; every other search keeps hashed values and refills from Postgres. The orchestrator (services/indexing/orchestratorServer.ts) passes a Claw route's request on as it came.
apps/backend/src|transformRequest|member|zero/encryptedMutation.ts:1,middleware/encryptedRoute.ts:1,services/callAi/gatewayLlm.ts:2,services/encryption/transformForRecipient.ts:1,workflowsV2/encryption/workflowTransit.ts:1|A mutator gets its args transformed by defineContractMutator (encryptedMutation.ts); a REST route by encryptedRoute(); the Vespa gateway's twins by gatewayTwinsToDek (transformForRecipient.ts).
apps/backend/src/workflowsV2|openFor[A-Z][A-Za-z]*|name|encryption/workflowTransit.ts:1,encryption/workflowForm.ts:2|The workflow worker never opens content: a step carries it sealed (encryption/sealedInput.ts) and hands text work to the encryption service (compose, facts). workflowTransit.ts reads a sealed value's ciphertext to carry it (storedOf); workflowForm.ts hands a browser's sealed form to the encryption service to split, as received.
apps/backend/src/workflowsV2|transformResponse|member||The workflow worker opens nothing: a step carries content sealed (encryption/sealedInput.ts), and the encryption service refuses transform-response on its lane.
apps/backend/src/workflowsV2|decryptBatch|member||The workflow worker never decrypts: a step carries content sealed (encryption/sealedInput.ts).
apps/backend/src|splitWorkflowForm|member|workflowsV2/encryption/workflowForm.ts:1|Split a browser's sealed workflow form with workflowForm() from workflowsV2/encryption/workflowForm.ts.
apps/backend/src|deriveFacts|member|services/encryption/facts.ts:1|Ask for the facts with tx.read(query, { <column>: { <fact>: derive.<fact> } }).
apps/backend/src|compose|member|services/encryption/unreadableBuilder.ts:1|Build the value with composeSafe() from services/encryption/unreadableBuilder.ts.
apps/backend/src|matchKeywords|member|services/encryption/unreadableBuilder.ts:1|Match a sealed message's keywords with matchKeywordsSafe() from services/encryption/unreadableBuilder.ts.
apps/backend/src|notificationPreviewForLogin|member|services/encryption/unreadableBuilder.ts:1|Encrypt a notification preview for a client with previewForLogin() from services/encryption/unreadableBuilder.ts.
apps/backend/src|mintScopeToken|name|services/encryption/scopeToken.ts:1,services/scopeHeaders.ts:3,queues/jobScopeHooks.ts:1,queues/scopeBackfill.ts:1,api/internal-api/scope-token/scope-token.controller.ts:1|The scope token (x-scope-token) says which workspace a request is for, and which record (parent) the work is for. It is signed only for a call (scopeHeaders.ts: from the tenant context where the request's own access token does not do, for another record than the running job's in its workspace, and the transcription agent's token for its call), for queued work (queues/jobScopeHooks.ts childScopeToken, for the job's parent in the workspace it is queued from; queues/scopeBackfill.ts, the same for jobs queued before tokens), and for a worker's child record (api/internal-api/scope-token: derived from the running job's token, in its workspace): open the right scope (asService / inWorkspace) around the call instead.
apps/backend/src/workers|setInterval|name|callValidationWorker.ts:1,decisionEvaluationWorker.ts:1,gmailPubSubPullWorker.ts:1,radarExecutionWorker.ts:1,socialMediaSyncWorker.ts:2|A timer in a worker runs outside any job, so the calls it makes to other services carry no scope token. Have the backend queue a job instead; a new timer needs the owners' review.
apps/backend/src|signScopeToken|name|services/encryption/scopeToken.ts:2|Scope tokens are signed only by mintScopeToken, which takes the workspace from the tenant context, never from an argument.
apps/backend/src|tokenSignKey|name|services/tokenSignKey.ts:4,services/encryption/scopeToken.ts:1,services/jwtService.ts:2,services/clawUserToken.ts:1|The token key (TOKEN_SIGNING_KEY) is read only by services/tokenSignKey.ts; scope tokens, access tokens and Claw user tokens reach it through their own modules.
apps/backend/src|signToken|name|services/tokenSignKey.ts:1,services/jwtService.ts:1,services/clawUserToken.ts:1|Users' tokens are signed only as access tokens (jwtService.generateToken) and Claw user tokens (mintClawUserToken); scope tokens by mintScopeToken.
apps/backend/src|[A-Za-z]*PrismaClient|new|database/client.ts:2,database/commonClient.ts:2,test/setup.ts:1,database/prisma-encryption-extension.ts:0/1|A Prisma client of its own skips the ACL and the unreadable layer (sealed columns come back as plain strings). Use db / commonDb from database/.
apps/backend/src|pg|module|zero/server.ts:1|A pg connection skips Prisma, its ACL and the unreadable layer. The app database is read through db; zero-cache is the one place that connects directly.
apps/backend/src|pg-pool|module||A pg pool skips Prisma, its ACL and the unreadable layer. Use db from database/.
apps/backend/src|postgres|module||A postgres connection skips Prisma, its ACL and the unreadable layer. Use db from database/.
packages/shared/src|openFor[A-Z][A-Za-z]*|name||Shared (client) code never holds an UnreadableString, so it never opens one.
packages/transform/src|openFor[A-Z][A-Za-z]*|name||Transform gets the unreadable inputs as plain strings: the backend opens them at its doors before they arrive.
packages/spec/src|openFor[A-Z][A-Za-z]*|name|core/unreadable-string.ts:5,index.ts:1|The doors are defined in core/unreadable-string.ts; no other spec helper may open a value on the backend's behalf.
packages/shared/src|reveal|name||Shared (client) code never holds an UnreadableString: UnreadableString and reveal live in @xyne/spec.
packages/spec/src|reveal|name|core/unreadable-string.ts:6|reveal() is private to core/unreadable-string.ts: the five doors there are the only way to open a value.
packages/transform/src|reveal|name||Transform code never reads an UnreadableString: the compose runner gets the unreadable inputs as plain strings.
EOF

if [ -t 1 ]; then
  RED='\033[1;31m'; GREEN='\033[1;32m'; RESET='\033[0m'
else
  RED=''; GREEN=''; RESET=''
fi

# The lines of `file` that use `name` (of `kind`), as `rel:line:text`. With skipimports=1, import and
# re-export lines are left out: that is the count an allowed file's `file:N` pins.
scan() {
  awk -v rel="$2" -v name="$3" -v kind="$4" -v skipimports="$5" '
      BEGIN { id = "[A-Za-z0-9_$]" }
      {
        line = $0
        t = line; sub(/^[ \t]+/, "", t)
        # Comment lines, including the body of a /** ... */ block.
        if (t ~ /^(\/\/|\*|\/\*)/) next
        # Counting the uses in an allowed file: a plain import is not a use. An import that renames
        # the name (`name as other`) is: calls through `other` would not be counted. Export lines
        # are uses: a re-export (`export { name as x } from`) hands the name to other files.
        # For module, the import itself is the use.
        if (skipimports && kind != "module") {
          renames = (t ~ ("(^|[^A-Za-z0-9_$])" name "[ \t]+as[ \t]"))
          if (inimport) { if (t ~ /\}/) inimport = 0; if (!renames) next }
          else if (t ~ /^import([ \t]+type)?[ \t]*\{[^}]*$/) { inimport = 1; if (!renames) next }
          else if (t ~ /^import[ \t]/ && !renames) next
        }
        hit = 0
        # By name in brackets, before string literals are blanked: x["name"], x[`name`].
        if (line ~ ("\\[[ \t]*[\"\047`]" name "[\"\047`][ \t]*\\]")) hit = 1
        # reveal: the module itself, from any import, export or require.
        if (kind == "word" && line ~ /unreadable-string/ && line ~ /(import|export|require|from)/) hit = 1
        # Everything else: blank string literals, drop a trailing comment, then look for the name.
        code = line
        gsub(/"([^"\\]|\\.)*"/, "\"\"", code)
        gsub(/\047([^\047\\]|\\.)*\047/, "\047\047", code)
        # A template literal: blank its text but keep the code in each ${...}, where a call can hide.
        out = ""
        while (match(code, /`([^`\\]|\\.)*`/)) {
          start = RSTART; len = RLENGTH; lit = substr(code, start, len); keep = ""
          while (match(lit, /\$\{[^}]*\}/)) { keep = keep " " substr(lit, RSTART + 2, RLENGTH - 3); lit = substr(lit, RSTART + RLENGTH) }
          out = out substr(code, 1, start - 1) "``" keep " "
          code = substr(code, start + len)
        }
        code = out code
        sub(/\/\/.*$/, "", code)
        word = "(^|[^A-Za-z0-9_$])" name "([^A-Za-z0-9_$]|$)"
        if ((kind == "word" || kind == "name") && code ~ word) hit = 1
        # module: an import, export, require or dynamic import of the module `name` (or a file in it).
        if (kind == "module" && line ~ ("(from|require[ \t]*[(]|import[ \t]*[(])[ \t]*[\"\047`]" name "(/[^\"\047`]*)?[\"\047`]")) hit = 1
        # new: constructing the class `name`, and the ways around a plain `new name(`: an alias
        # (`name as X`, `= name`) or a subclass (`extends name`).
        if (kind == "new") {
          if (code ~ ("new[ \t]+([A-Za-z0-9_$]+[ \t]*\.[ \t]*)?" name "([^A-Za-z0-9_$]|$)")) hit = 1
          if (code ~ ("(^|[^A-Za-z0-9_$])" name "[ \t]+as[ \t]")) hit = 1
          if (code ~ ("(=|extends)[ \t]*" name "[ \t]*([;,)]|$)")) hit = 1
        }
        if (kind == "member") {
          if (code ~ ("\\.[ \t]*" name "([^A-Za-z0-9_$]|$)")) hit = 1
          if (code ~ ("\\{[^}]*" word "[^}]*\\}[ \t]*=([^=>]|$)")) hit = 1
        }
        if (hit) printf "%s:%d:%s\n", rel, NR, line
      }' "$1"
}

failed=0

while IFS='|' read -r dir name kind allowed hint; do
  [ -n "$name" ] || continue
  FILES=$(find "$REPO_ROOT/$dir" \( -name '*.ts' -o -name '*.tsx' \) -type f 2>/dev/null | grep -vE "$EXCLUDED_RE" | sort)
  # Only files that mention the name (or, for reveal, the unreadable-string module) can hit: a
  # plain-text search narrows them before the awk below parses each one.
  needles=(-e "$name")
  [ "$kind" = "word" ] && needles+=(-e unreadable-string)
  [ -n "$FILES" ] && FILES=$(printf '%s\n' "$FILES" | tr '\n' '\0' | xargs -0 grep -lE "${needles[@]}" 2>/dev/null || true)
  hits=""
  miscounts=""
  seen=","
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    rel="${file#"$REPO_ROOT"/}"
    short="${rel#"$dir"/}"
    case ",$allowed" in
      *",$short:"*)
        pinned="${allowed#*"$short:"}"
        pinned="${pinned%%,*}"
        seen="${seen}${short},"
        count=$(scan "$file" "$rel" "$name" "$kind" 1 | grep -c . || true)
        case "/$pinned/" in
          *"/$count/"*) ;;
          *)
            miscounts="${miscounts}${rel}: ${count} uses, pinned ${pinned}"$'\n'
            miscounts="${miscounts}$(scan "$file" "$rel" "$name" "$kind" 1 | sed 's/^/    /')"$'\n'
            ;;
        esac
        continue
        ;;
    esac
    h=$(scan "$file" "$rel" "$name" "$kind" 0)
    [ -n "$h" ] && hits="${hits}${h}"$'\n'
  done <<< "$FILES"
  # An allowed file that no longer names it at all.
  for entry in $(printf '%s' "$allowed" | tr ',' ' '); do
    case "$seen" in *",${entry%:*},"*) continue ;; esac
    case "/${entry##*:}/" in */0/*) continue ;; esac
    miscounts="${miscounts}${dir}/${entry%:*}: 0 uses, pinned ${entry##*:}"$'\n'
  done

  if [ -n "$miscounts" ]; then
    failed=1
    echo -e "${RED}❌ Unreadable boundary guard: the uses of ${name} in its allowed files changed${RESET}"
    echo ""
    echo "$miscounts" | sed '/^$/d' | sed 's/^/    /'
    echo ""
    echo "  Each allowed file's number of uses is pinned in this script's RULES (\`file:N\`). A new use"
    echo "  (a call, or a helper that opens a value for other files) needs the owners' review: change"
    echo "  the number in scripts/validate-unreadable-boundaries.sh and say why in the PR."
    echo ""
  fi

  if [ -n "$hits" ]; then
    failed=1
    echo -e "${RED}❌ Unreadable boundary guard: ${name} used outside its files in ${dir}${RESET}"
    echo ""
    echo "$hits" | sed '/^$/d' | sed 's/^/    /'
    echo ""
    echo "  $hint"
    echo "  Allowed in ${dir}: $(echo "$allowed" | sed -e "s#:[0-9]*##g" -e "s#,#, #g")"
    echo ""
  fi
done <<< "$RULES"

# Raw SQL skips the unreadable layer (apps/backend/src/database/unreadableLayer.ts): its rows come back
# as plain strings. A raw query naming a sealed column (UNREADABLE_PRISMA_COLUMNS) fails here, unless the query
# carries an `unreadable-raw-sql-ok: <reason>` comment saying why its rows never reach code as text.
# The sealed columns: the lists UNREADABLE_PRISMA_COLUMNS uses, in @xyne/spec (core/columns.ts:
# `const <list> = ['a', 'b'] as const;` lines, then `  <Model>: <list>,` inside UNREADABLE_PRISMA_COLUMNS).
SEALED_FILE="$REPO_ROOT/packages/spec/src/core/columns.ts"
if [ -f "$SEALED_FILE" ]; then
  SEALED_COLS=$(awk '
      /^const [A-Za-z_]+ = \[/ { v = $2; l = $0; sub(/^[^[]*\[/, "", l); sub(/\].*$/, "", l); lists[v] = l; next }
      /^export const UNREADABLE_PRISMA_COLUMNS/ { on = 1; next }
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

# The encryption service's transit decrypt route is gone: it answered plaintext to the backend. Nothing
# may call it again (a gateway answer is read as facts or sealed values, a request field through
# transform-request).
decrypt_calls=$(find "$REPO_ROOT/apps" "$REPO_ROOT/packages" \( -name '*.ts' -o -name '*.tsx' \) -type f -not -path '*/node_modules/*' 2>/dev/null \
  | xargs grep -nE "/internal/transit/decrypt([^-A-Za-z]|$)" 2>/dev/null || true)
if [ -n "$decrypt_calls" ]; then
  echo "The transit decrypt route was removed (it answered plaintext to the backend); nothing may call it:"
  echo "$decrypt_calls"
  failed=1
fi

if [ "$failed" -ne 0 ]; then
  echo "Each of these turns an encrypted value into another form (or reads it). They stay in the files"
  echo "above so no other code can see or convert a sensitive value. See scripts/validate-unreadable-boundaries.sh."
  exit 1
fi

echo -e "${GREEN}✅ Unreadable boundary guard: the five UnreadableString doors, transformRequest, deriveFacts and compose stay in their files, and no new Prisma client or pg connection (apps/backend, packages/shared, packages/spec, packages/transform).${RESET}"
exit 0
