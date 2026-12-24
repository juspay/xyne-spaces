# Cmd+K Go To and Keyboard E2E Flow
> The rest of /goto's destinations, and driving the command list with the keyboard only.
> Read-only: user-1 only moves between pages, so these scenarios are safe beside every other spec.

## /goto Drafts -> opens the Drafts tab
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/goto Drafts" in command menu
* Picking "Drafts" in command menu
* verifying user is redirected to "/chat/drafts-sent"
* verifying "[role='dialog'] [cmdk-root]" is not visible

## /goto Bookmarks -> opens the Bookmarks page
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/goto Bookmarks" in command menu
* Picking "Bookmarks" in command menu
* verifying user is redirected to "/chat/bookmarks"

## /goto Unreads -> opens the Unreads page
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/goto Unreads" in command menu
* Picking "Unreads" in command menu
* verifying user is redirected to "/chat/dir/unreads"

## /goto Profile -> opens the user's own profile
* Using browser
* Ensuring user "user-1" is logged in
* opening baseline DM for user "user-1"
* Opening command menu
* Typing "/goto Profile" in command menu
* Picking "Profile" in command menu
* verifying user is redirected to "/profile/*"

## /goto Preferences -> opens the Preferences window without leaving the page
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/goto Preferences" in command menu
* Picking "Preferences" in command menu
* waiting for "[role='dialog'] [cmdk-root]" to disappear
* verifying "[data-testid='dialog-content'] [data-testid='theme-btn-classic']" is visible
* verifying user is redirected to "/calls"

## A partly typed command lists only the commands it matches
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/c" in command menu
* verifying "[role='dialog'] [cmdk-item][data-command-word='chat']" is visible
* verifying "[role='dialog'] [cmdk-item][data-command-word='call']" is visible
* verifying "[role='dialog'] [cmdk-item][data-command-word='goto']" is not visible

## A command typed in capitals still works
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/GOTO Bookmarks" in command menu
* Picking "Bookmarks" in command menu
* verifying user is redirected to "/chat/bookmarks"

## Arrow keys and Enter pick a command and a section without the mouse
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/" in command menu
* verifying "[role='dialog'] [cmdk-item][data-command-word='chat'][aria-selected='true']" is visible
* pressing "ArrowDown"
* pressing "ArrowDown"
* verifying "[role='dialog'] [cmdk-item][data-command-word='goto'][aria-selected='true']" is visible
* pressing "Enter"
* verifying "[role='dialog'] [cmdk-item][data-item-label='Unreads']" is visible
* Typing "Unreads" in command menu
* verifying "[role='dialog'] [cmdk-item][data-item-label='Unreads'][aria-selected='true']" is visible
* pressing "Enter"
* verifying user is redirected to "/chat/dir/unreads"

## Cmd+G opens the command menu too
* Using browser
* Ensuring user "user-1" is logged in
* navigating via sidebar to "calls"
* pressing "ControlOrMeta+g"
* waiting for "[role='dialog'] [cmdk-root] [contenteditable='true']" to appear

## The search button at the top opens the command menu
* Using browser
* Ensuring user "user-1" is logged in
* Navigating to chat
* clicking on "[data-track-category='APP_NAVIGATOR'][data-track-name='OPEN_SEARCH']"
* waiting for "[role='dialog'] [cmdk-root] [contenteditable='true']" to appear

## Clicking outside closes the command menu
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* clicking outside "[role='dialog'] [cmdk-root]"
* waiting for "[role='dialog'] [cmdk-root]" to disappear
* verifying user is redirected to "/calls"
