#!/bin/bash
# End-to-end checks against a running bot (Docker or Kata), through its control API.
# Usage: ./test.sh            all checks, including a real call the bot starts in #general
#        ./test.sh --no-call  skip the call checks (no call is started)
# Needs: the bot running (./run.sh or kata/up.sh), the dev stack, Ming reachable, psql for the call checks.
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
check "control API answers" "$(get /status 10)" '"callUrl"'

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

if [ "$CALL" = 1 ]; then
  echo "Call (the bot starts a call in #general)"
  [ -f .env ] && set -a && . ./.env && set +a
  db="${DATABASE_URL:-$(grep -E '^DATABASE_URL=' ../../apps/backend/.env.local 2>/dev/null | cut -d= -f2- | tr -d '"')}"; db="${db%%\?*}"
  channel="$(psql "$db" -Atc "select '/' || \"workspaceId\" || '/chat/dir/' || id from channels where name='general' order by \"createdAt\" limit 1" 2>/dev/null)"
  if [ -z "$channel" ]; then fail=$((fail+1)); echo "  FAIL couldn't find #general in the database (set DATABASE_URL)"; else
    check "start a call"          "$(post "/start-call?channel=$channel" 300)"                  '"ok":true'
    check "voice bridge running"  "$(get /status 10)"                                           '"bridge":true'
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
