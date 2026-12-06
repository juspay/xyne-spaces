#!/bin/bash
# End-to-end checks against a running bot (Docker or Kata), through its control API.
# Usage: ./test.sh            all checks, including joining the newest active call as an agent
#        ./test.sh --no-call  skip the call checks
# Needs: the bot running (./run.sh or kata/up.sh) and its image built, the dev stack, Ming reachable, and for the call
# checks psql plus a call you have started in the dashboard (created with LOCAL_DISABLE_CALL_E2EE=true).
set -uo pipefail
cd "$(dirname "$0")"
API="${CONTROL:-http://localhost:7700}"
CALL=1; [ "${1:-}" = "--no-call" ] && CALL=0
pass=0; fail=0

check() {   # check "name" "response" "regex the response must match"
  if printf '%s' "$2" | grep -qiE "$3"; then pass=$((pass+1)); printf '  \033[32mPASS\033[0m %s\n' "$1"
  else fail=$((fail+1)); printf '  \033[31mFAIL\033[0m %s\n       got: %s\n' "$1" "$(printf '%s' "$2" | head -c 300)"; fi
}
get()   { curl -s -m "${2:-60}" "$API$1"; }
route() { curl -s -m 120 -G "$API/route" --data-urlencode "text=$1"; }
tool()  { curl -s -m "${4:-180}" -X POST -G "$API/tool" --data-urlencode "name=$1" --data-urlencode "args=$2" --data-urlencode "text=${3:-}"; }
post()  { curl -s -m "${2:-240}" -X POST "$API$1"; }

echo "Bot"
check "control API answers" "$(get /status 10)" '"inCall"'

echo "Router (words -> tools; needs the Ming server)"
check "search request"                "$(route 'search for livekit docs')"                       '"search_web"'
check "'opening' a misheard URL"      "$(route 'try opening spaces dot justpay dot zine dot ai')" 'spaces\.juspay\.xyne\.ai'
check "scroll"                        "$(route 'continue to down')"                              '"scroll_page"'
check "draw a diagram (call board)"   "$(route 'create a flow diagram on how compilers work')"    '"draw_diagram".*"nodes"'
check "draw a diagram in Excalidraw"  "$(route 'draw the login flow in excalidraw: user, login page, auth service')" '"target": ?"excalidraw"'
check "add a note"                    "$(route 'add a note saying ship it on Monday')"           '"add_note"'
check "small talk triggers nothing"   "$(route 'how was your weekend')"                          '"calls":\[\]'

echo "Browsing (work window)"
check "search"            "$(tool search_web '{"query":"rust documentation"}')"   'Showing web results'
check "open first result" "$(tool click_text '{"text":"first link"}')"            'Opened result 1'
check "read the page"     "$(tool read_page '{}')"                                'shared screen shows'
check "scroll"            "$(tool scroll_page '{"direction":"down"}')"            'Scrolled down'
check "go back"           "$(tool go_back '{}')"                                  'Went back'
check "type into a box"   "$(tool open_website '{"url":"https://duckduckgo.com"}' >/dev/null; tool type_text '{"text":"excalidraw","press_enter":true}')" 'Typed .{1,2}excalidraw.{1,2} and pressed Enter'

echo "Excalidraw"
check "draw a diagram"  "$(tool draw_diagram '{"nodes":[{"id":"a","label":"Agent"},{"id":"b","label":"Browser"}],"edges":[{"from":"a","to":"b"}]}' 'draw it in excalidraw')" 'Excalidraw whiteboard'
check "add a note"      "$(tool add_note '{"text":"test note"}' 'add a note in excalidraw')"  'note saying .{1,2}test note.{1,2} on the Excalidraw'
check "undo"            "$(tool undo_whiteboard '{}' 'undo in excalidraw')"                    'Undid'
check "clear"           "$(tool clear_whiteboard '{}' 'clear excalidraw')"                     'Cleared the whiteboard'

echo "Guards"
check "'next slide' doesn't stop sharing" "$(tool set_screen_share '{"on":false}' 'next slide')" 'stays on'

echo "Ownership (a temporary room with three fake people; the bot must not be in a call)"
# Runs agent/test/ownership.mjs from the bot's image, which has its dependencies.
while IFS= read -r line; do
  case "$line" in
    PASS\ *) pass=$((pass+1)); printf '  \033[32mPASS\033[0m %s\n' "${line#PASS }" ;;
    FAIL\ *) fail=$((fail+1)); printf '  \033[31mFAIL\033[0m %s\n' "${line#FAIL }" ;;
  esac
done < <(docker run --rm --network host -e CONTROL="$API" --entrypoint node ming-call-sandbox /agent/test/ownership.mjs 2>&1)

if [ "$CALL" = 1 ]; then
  echo "Call (Ming joins the newest active call as an agent)"
  [ -f .env ] && set -a && . ./.env && set +a
  db="${DATABASE_URL:-$(grep -E '^DATABASE_URL=' ../../apps/backend/.env.local 2>/dev/null | cut -d= -f2- | tr -d '"')}"; db="${db%%\?*}"
  call="$(psql "$db" -Atc "select \"externalId\" from calls where status='ACTIVE' order by \"createdAt\" desc limit 1" 2>/dev/null)"
  if [ -z "$call" ]; then fail=$((fail+1)); echo "  FAIL no active call: start one in the dashboard first (or run with --no-call)"; else
    check "join the call"         "$(post "/join?url=/call/$call" 120)"                         '"ok":true'
    check "in the call as agent"  "$(get /status 10)"                                           '"inCall":true.*"identity":"agent-'
    check "voice bridge running"  "$(get /status 10)"                                           '"bridge":true'
    check "mic off"               "$(post '/mic?on=false' 30)"                                  '"ok":true'
    check "mic on"                "$(post '/mic?on=true' 30)"                                   '"ok":true'
    check "screen share on"       "$(tool set_screen_share '{"on":true}' 'share your screen')"  'sharing is now on'
    check "screen share off"      "$(tool set_screen_share '{"on":false}' 'stop sharing your screen')" 'sharing is now off'
    check "call whiteboard: draw" "$(tool draw_diagram '{"nodes":[{"id":"a","label":"Start","shape":"ellipse"},{"id":"b","label":"Agent"},{"id":"c","label":"Call"}],"edges":[{"from":"a","to":"b"},{"from":"b","to":"c","label":"joins"}]}' 'draw it on the call whiteboard' 300)" 'on the call whiteboard'
    check "call whiteboard: note" "$(tool add_note '{"text":"tests passed"}' 'add a note on the call whiteboard')" 'on the call whiteboard'
    check "call whiteboard: clear" "$(tool clear_whiteboard '{}' 'clear the call whiteboard')"  'Cleared the call whiteboard'
    check "leave the call"        "$(post /leave 60)"                                            '"ok":true'
  fi
fi

echo; echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
