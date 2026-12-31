# Cmd+K Slash Commands E2E Flow
> Quick commands typed at the start of the Cmd+K search box: /chat, /call, /goto, and Esc to close.
> user-89 and user-90 belong to this spec, so the /chat DM and the /call never clash with other specs.

## /chat to a person -> the message is sent without leaving the page and the person receives it
* Using browser
* Logging in user "user-90" on temp browser "cmdk-browser-1"
* Ensuring user "user-89" is logged in
* Opening command menu
* Typing "/chat user:user-90.name" in command menu
* Picking "user:user-90.name" in command menu
* waiting for "[role='dialog'] [data-testid='message-input']" to appear
* generating net-new message details "message-1" with text "Hello via cmdk chat" in dm "dm-cmdk" for user "user-89"
* typing stored user "user-89" dm "dm-cmdk" message "message-1" in "[role='dialog'] [data-testid='message-input']"
* Sending command menu message
* verifying user is redirected to "/calls"
* verifying "Message sent to user:user-90.name" is visible in "body"
* switching to temp browser "cmdk-browser-1"
* Opening DM from user "user-89"
* waiting for stored user "user-89" dm "dm-cmdk" message "message-1" to appear in virtuoso list
* Verifying stored message "message-1" in dm "dm-cmdk" for user "user-89" is visible in current conversation

## /chat to a channel -> another channel member receives the message
* Using browser
* Logging in user "admin-1" on temp browser "cmdk-browser-2"
* Ensuring user "user-1" is logged in
* ensuring channel "channel-1" exists in fixture for user "user-1"
* Opening command menu
* Typing "/chat user:user-1.channels.channel-1.name" in command menu
* Picking "user:user-1.channels.channel-1.name" in command menu
* waiting for "[role='dialog'] [data-testid='message-input']" to appear
* generating net-new message details "message-1" with text "Hello via cmdk channel" in channel "channel-1" for user "user-1"
* typing stored user "user-1" channel "channel-1" message "message-1" in "[role='dialog'] [data-testid='message-input']"
* Sending command menu message
* verifying "Message sent to #user:user-1.channels.channel-1.name" is visible in "body"
* switching to temp browser "cmdk-browser-2"
* Navigating to channel "channel-1" for user "admin-1"
* Verifying stored message "message-1" in channel "channel-1" for user "user-1" is visible in current conversation

## /call to a person -> the call starts and the person can accept it
> Quarantined: calls can't start in the Docker test stack since #4424 (no egress gateway or
> TRANSIT_PROXY_EGRESS_URL there; /calls/initiate returns 500). Remove the tag once that lands.
tags: quarantine
* Using browser
* Logging in user "user-90" on temp browser "cmdk-browser-3"
* Ensuring user "user-89" is logged in
* Opening command menu
* Typing "/call user:user-90.name" in command menu
* Picking "user:user-90.name" in command menu
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* switching to temp browser "cmdk-browser-3"
* waiting for "[data-testid='incoming-call-modal']" to appear
* clicking on "[data-track-name='ACCEPT_INCOMING_CALL']"
* waiting for "[data-testid='incoming-call-modal']" to disappear
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* clicking on "[data-testid='end-call-button']"
* waiting for "[data-testid='call-window']" to disappear

## /goto Recordings -> opens the Recordings page
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/goto Recordings" in command menu
* Picking "Recordings" in command menu
* verifying user is redirected to "/recordings"
* waiting for "[data-testid='recordings-v2-page']" to appear
* verifying "[role='dialog'] [cmdk-root]" is not visible

## /goto Threads -> opens the Threads page
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/goto Threads" in command menu
* Picking "Threads" in command menu
* verifying user is redirected to "/chat/dir/threads"
* verifying "[role='dialog'] [cmdk-root]" is not visible

## An unknown command shows no matching commands
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* Typing "/xyz" in command menu
* verifying "No matching commands" is visible in "[role='dialog'] [cmdk-root]"

## Esc closes the command menu without leaving the page
* Using browser
* Ensuring user "user-1" is logged in
* Opening command menu
* pressing "Escape"
* waiting for "[role='dialog'] [cmdk-root]" to disappear
* verifying user is redirected to "/calls"

## /chat: the X button goes back to the picker to choose someone else
* Using browser
* Logging in user "user-90" on temp browser "cmdk-browser-4"
* Ensuring user "user-89" is logged in
* Opening command menu
* Typing "/chat user:user-90.name" in command menu
* Picking "user:user-90.name" in command menu
* waiting for "[role='dialog'] [data-testid='message-input']" to appear
* clicking on "[role='dialog'] [aria-label='Change target']"
* waiting for "[role='dialog'] [data-testid='message-input']" to disappear
* verifying "[role='dialog'] [cmdk-root] [contenteditable='true']" is visible
* verifying "user:user-90.name" is visible in "[role='dialog'] [cmdk-list]"

## /chat: Esc while typing closes Cmd+K and sends nothing
* Using browser
* Logging in user "user-90" on temp browser "cmdk-browser-5"
* Ensuring user "user-89" is logged in
* creating dm "dm-cmdk-esc" via API for user "user-89" with user "user-90"
* Opening command menu
* Typing "/chat user:user-90.name" in command menu
* Picking "user:user-90.name" in command menu
* waiting for "[role='dialog'] [data-testid='message-input']" to appear
* generating net-new message details "message-unsent" with text "Never sent from cmdk" in dm "dm-cmdk-esc" for user "user-89"
* typing stored user "user-89" dm "dm-cmdk-esc" message "message-unsent" in "[role='dialog'] [data-testid='message-input']"
* pressing "Escape"
* waiting for "[role='dialog'] [cmdk-root]" to disappear
* opening stored path "user-89.dms.dm-cmdk-esc.url"
* waiting for network to be idle
* waiting for sync engine to settle
* verifying text containing "user:user-89.dms.dm-cmdk-esc.messages.message-unsent.text" is not visible in "body"

## /chat with a file attached -> the person receives the message and the file
* Using browser
* Logging in user "user-90" on temp browser "cmdk-browser-6"
* Ensuring user "user-89" is logged in
* Opening command menu
* Typing "/chat user:user-90.name" in command menu
* Picking "user:user-90.name" in command menu
* waiting for "[role='dialog'] [data-testid='message-input']" to appear
* generating net-new message details "message-file" with text "File via cmdk chat" in dm "dm-cmdk-file" for user "user-89"
* typing stored user "user-89" dm "dm-cmdk-file" message "message-file" in "[role='dialog'] [data-testid='message-input']"
* attaching fixture file "sample-notes.txt" to "[role='dialog'] input[type='file']"
* waiting for attachment "sample-notes.txt" to finish uploading
* Sending command menu message
* switching to temp browser "cmdk-browser-6"
* Opening DM from user "user-89"
* waiting for stored user "user-89" dm "dm-cmdk-file" message "message-file" to appear in virtuoso list
* Verifying stored message "message-file" in dm "dm-cmdk-file" for user "user-89" is visible in current conversation
* verifying "sample-notes.txt" is visible in "[data-testid='virtuoso-item-list']"

## /call to a channel -> asks to confirm, then starts the call
> Quarantined: calls can't start in the Docker test stack since #4424 (no egress gateway or
> TRANSIT_PROXY_EGRESS_URL there; /calls/initiate returns 500). Remove the tag once that lands.
tags: quarantine
* Using browser
* Logging in user "user-90" on temp browser "cmdk-browser-7"
* Ensuring user "user-89" is logged in
* creating "public" channel "channel-cmdk-call" via API for user "user-89" in project "project-1" with members "user-90"
* Opening command menu
* Typing "/call user:user-89.channels.channel-cmdk-call.name" in command menu
* Picking "user:user-89.channels.channel-cmdk-call.name" in command menu
* waiting for "[data-testid='confirm-call-modal']" to appear
* clicking on "[data-testid='confirm-call-button']"
* waiting up to "60" seconds for "[data-testid='call-window']" to appear
* clicking on "[data-testid='end-call-button']"
* clicking on "[data-track-name='END_CALL_CONFIRM_SOLO']" if visible
* waiting for "[data-testid='call-window']" to disappear
